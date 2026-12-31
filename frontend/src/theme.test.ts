// @vitest-environment jsdom

import { existsSync, readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { THEMES, applyTheme, loadTheme, slugifyTheme } from "./theme";

const DEFAULT_THEME = "Midnight Cloud 8";

describe("AILA theme behavior", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = "";
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.removeAttribute("data-mode");
    document.documentElement.removeAttribute("data-ag-theme-mode");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  for (const [name, , mode] of THEMES) {
    it(`applies, persists, and restores ${name}`, () => {
      const root = document.documentElement;
      root.classList.toggle("dark", mode === "light");

      applyTheme(name);

      expect(root.classList.contains("dark")).toBe(mode === "dark");
      expect(root.getAttribute("data-theme")).toBe(slugifyTheme(name));
      expect(root.getAttribute("data-mode")).toBe(mode);
      expect(root.getAttribute("data-ag-theme-mode")).toBe(mode);
      expect(localStorage.getItem("aila-theme")).toBe(name);
      expect(localStorage.getItem("aila-mode")).toBe(mode);

      root.className = "";
      root.removeAttribute("data-theme");
      root.removeAttribute("data-mode");

      expect(loadTheme()).toBe(name);
      expect(root.classList.contains("dark")).toBe(mode === "dark");
      expect(root.getAttribute("data-theme")).toBe(slugifyTheme(name));
      expect(root.getAttribute("data-mode")).toBe(mode);
      expect(root.getAttribute("data-ag-theme-mode")).toBe(mode);
      expect(localStorage.getItem("aila-theme")).toBe(name);
      expect(localStorage.getItem("aila-mode")).toBe(mode);
    });
  }

  it.each([null, "obsolete-theme", "unknown-theme"])(
    "restores Midnight Cloud 8 when the stored value is %s",
    (stored) => {
      if (stored === null) localStorage.removeItem("aila-theme");
      else localStorage.setItem("aila-theme", stored);
      document.documentElement.setAttribute("data-mode", "light");

      expect(loadTheme()).toBe(DEFAULT_THEME);
      expect(document.documentElement.classList.contains("dark")).toBe(true);
      expect(document.documentElement.getAttribute("data-theme")).toBe("midnight-cloud-8");
      expect(document.documentElement.getAttribute("data-mode")).toBe("dark");
      expect(localStorage.getItem("aila-theme")).toBe(DEFAULT_THEME);
      expect(localStorage.getItem("aila-mode")).toBe("dark");
    },
  );

  it("defaults an unknown applied value to Midnight Cloud 8", () => {
    document.documentElement.setAttribute("data-mode", "light");

    applyTheme("obsolete-theme");

    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.getAttribute("data-theme")).toBe("midnight-cloud-8");
    expect(document.documentElement.getAttribute("data-mode")).toBe("dark");
    expect(localStorage.getItem("aila-theme")).toBe(DEFAULT_THEME);
    expect(localStorage.getItem("aila-mode")).toBe("dark");
  });

  it("still applies a selection when storage writes are unavailable", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Storage disabled", "SecurityError");
    });

    expect(() => applyTheme("Vendetta")).not.toThrow();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.getAttribute("data-theme")).toBe("vendetta");
    expect(document.documentElement.getAttribute("data-mode")).toBe("dark");
  });

  it("still applies the default when storage reads are unavailable", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("Storage disabled", "SecurityError");
    });

    expect(loadTheme()).toBe(DEFAULT_THEME);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.getAttribute("data-theme")).toBe("midnight-cloud-8");
    expect(document.documentElement.getAttribute("data-mode")).toBe("dark");
  });
});

const globalsCss = readFileSync("src/styles/globals.css", "utf8");
const shellCss = readFileSync("src/styles/workstream-shell.css", "utf8");
const navigationCss = readFileSync("src/console/navigationGeometry.css", "utf8");
const html = readFileSync("index.html", "utf8");

function palette(slug: string): Record<string, string> {
  const block = new RegExp(`\\[data-theme="${slug}"\\]\\s*\\{([^}]*)\\}`).exec(globalsCss);
  if (!block) throw new Error(`missing palette ${slug}`);
  return Object.fromEntries(Array.from(block[1].matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6})/gi), (match) => [match[1], match[2]]));
}

function textPalette(slug: string): Record<string, string> {
  const colors = palette(slug);
  return {
    "text primary": colors["--aila-cream"],
    "text muted": colors["--aila-cream-muted"],
    "text faint / status muted": colors["--aila-cream-faint"],
    "link / accent": colors["--accent-interactive"] ?? colors["--aila-pink"],
    "status ok": colors["--status-ok-text"] ?? colors["--aila-mint"],
    "status info / live": colors["--status-info-text"] ?? colors["--aila-lavender"],
    "status warn": colors["--status-warn-text"] ?? colors["--aila-amber"],
    "status err": colors["--status-err-text"] ?? colors["--aila-error"],
    "status signal": colors["--status-signal-text"] ?? colors["--aila-soft-pink"],
  };
}

function mix(foreground: string, background: string, amount: number): string {
  const channels = [1, 3, 5].map((offset) => {
    const fg = Number.parseInt(foreground.slice(offset, offset + 2), 16);
    const bg = Number.parseInt(background.slice(offset, offset + 2), 16);
    return Math.round(fg * amount + bg * (1 - amount)).toString(16).padStart(2, "0");
  });
  return `#${channels.join("")}`;
}

const CORE_SURFACES = ["--aila-bg", "--aila-bg-sunk", "--aila-bg-raised", "--aila-bg-chrome", "--aila-bg-hover"];

function contrast(first: string, second: string): number {
  const luminance = (hex: string): number => {
    const channels = [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255);
    const linear = channels.map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  };
  const high = Math.max(luminance(first), luminance(second));
  const low = Math.min(luminance(first), luminance(second));
  return (high + 0.05) / (low + 0.05);
}

describe("presentation foundation", () => {
  it.each(THEMES)("%s keeps normal text, links, accents, and badge tones readable on core surfaces", (name) => {
    const slug = slugifyTheme(name);
    const colors = palette(slug);
    const foregrounds = textPalette(slug);
    for (const [foreground, color] of Object.entries(foregrounds)) {
      for (const surface of CORE_SURFACES) {
        expect(contrast(color, colors[surface]), `${name} ${foreground} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }

    const accentSurface = mix(colors["--aila-pink"], colors["--aila-bg-raised"], 0.12);
    expect(contrast(foregrounds["link / accent"], accentSurface), `${name} active accent surface`)
      .toBeGreaterThanOrEqual(4.5);
  });

  it("uses palette tokens instead of a hardcoded shell theme", () => {
    expect(shellCss).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(navigationCss).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(shellCss).toMatch(/body:has\(\.shell-root\),[\s\S]*background:\s*var\(--muted\)/);
    expect(navigationCss).toContain("transform: translateX(var(--drawer-hidden-offset))");
  });

  it("loads every declared local brand font and keeps native shell metrics", () => {
    expect(shellCss).not.toMatch(/Segoe UI|Consolas/);
    expect(shellCss).toContain("--aila-shell-inset: 0px");
    expect(shellCss).toContain("--aila-header-height: 54px");
    const fontUrls = new Set(Array.from(globalsCss.matchAll(/url\("(\/fonts\/[^"]+)"\)/g), (match) => match[1]));
    expect(fontUrls.size).toBe(5);
    expect(globalsCss).toMatch(/font-family:\s*"Monaspace Xenon";[^}]*MonaspaceXenon-Regular\.woff2[^}]*font-weight:\s*400/s);
    expect(globalsCss).toMatch(/font-family:\s*"Monaspace Xenon";[^}]*MonaspaceXenon-SemiBold\.woff2[^}]*font-weight:\s*600/s);
    for (const url of fontUrls) {
      expect(existsSync(`public${url}`), url).toBe(true);
      expect(html).toContain(`href="${url}"`);
    }
    expect(shellCss).toContain("font-family: var(--font-display)");
    expect(shellCss).toContain("font-family: var(--font-sans)");
    expect(shellCss).toContain("font-family: var(--font-mono)");
  });

  it("defines shared spacing and readable micro-label contracts", () => {
    for (const token of ["--surface-accent", "--space-5", "--space-8", "--space-12", "--micro-label-font-size", "--micro-label-letter-spacing", "--micro-label-text-transform"]) {
      expect(globalsCss).toContain(token);
    }
    expect(globalsCss).not.toMatch(/font-size:\s*(?:[0-9]px|10px|11px)\b/);
    expect(globalsCss).toContain(".micro-label {");
  });

  it("forces unclipped dark-on-light print output", () => {
    const printCss = globalsCss.slice(globalsCss.indexOf("@media print"));
    expect(printCss).toContain("@page");
    expect(printCss).toContain("color-scheme: light");
    expect(printCss).toMatch(/html,\s*body,\s*#root[\s\S]*overflow:\s*visible !important/);
    expect(printCss).toMatch(/\*,\s*\*::before,\s*\*::after[\s\S]*color:\s*#111111 !important/);
    expect(printCss).toContain("background-color: transparent !important");
    expect(printCss).toContain("position: static !important");
  });
});

describe("theme previews", () => {
  it("uses a matching semantic preview token for every theme", () => {
    for (const [name, , , preview] of THEMES) {
      expect(preview).toBe(`var(--theme-preview-${slugifyTheme(name)})`);
      expect(globalsCss).toContain(`--theme-preview-${slugifyTheme(name)}:`);
    }
  });
});
