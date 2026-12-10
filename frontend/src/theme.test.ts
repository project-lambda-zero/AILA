// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { THEMES, applyTheme, loadTheme, slugifyTheme } from "./theme";

const DEFAULT_THEME = "Midnight Cloud 8";
const CARBON_CLASSES = ["cds--white", "cds--g10", "cds--g90", "cds--g100"];

describe("AILA theme behavior", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = "";
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.removeAttribute("data-mode");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  for (const [name, , mode] of THEMES) {
    it(`applies, persists, and restores ${name}`, () => {
      document.documentElement.classList.add(...CARBON_CLASSES);

      applyTheme(name);

      const root = document.documentElement;
      const carbonClass = mode === "light" ? "cds--white" : "cds--g100";
      expect(root.classList.contains(carbonClass)).toBe(true);
      for (const otherClass of CARBON_CLASSES) {
        if (otherClass !== carbonClass) expect(root.classList.contains(otherClass)).toBe(false);
      }
      expect(root.getAttribute("data-theme")).toBe(slugifyTheme(name));
      expect(root.getAttribute("data-mode")).toBe(mode);
      expect(root.classList.contains("dark")).toBe(mode === "dark");
      expect(localStorage.getItem("aila-theme")).toBe(name);
      expect(localStorage.getItem("aila-mode")).toBe(mode);

      root.className = "";
      expect(loadTheme()).toBe(name);
      expect(root.classList.contains(carbonClass)).toBe(true);
      expect(root.getAttribute("data-theme")).toBe(slugifyTheme(name));
    });
  }

  it.each([null, "obsolete-theme", "g100", "Gray 100"])(
    "restores Midnight Cloud 8 when the stored value is %s",
    (stored) => {
      if (stored === null) localStorage.removeItem("aila-theme");
      else localStorage.setItem("aila-theme", stored);
      document.documentElement.classList.add("cds--white");

      expect(loadTheme()).toBe(DEFAULT_THEME);
      expect(document.documentElement.classList.contains("cds--g100")).toBe(true);
      expect(document.documentElement.classList.contains("cds--white")).toBe(false);
      expect(document.documentElement.getAttribute("data-theme")).toBe("midnight-cloud-8");
      expect(localStorage.getItem("aila-theme")).toBe(DEFAULT_THEME);
    },
  );

  it("defaults an unknown applied value to Midnight Cloud 8", () => {
    applyTheme("obsolete-theme");

    expect(document.documentElement.classList.contains("cds--g100")).toBe(true);
    expect(document.documentElement.getAttribute("data-theme")).toBe("midnight-cloud-8");
    expect(localStorage.getItem("aila-theme")).toBe(DEFAULT_THEME);
  });

  it("still applies a selection when storage writes are unavailable", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Storage disabled", "SecurityError");
    });

    expect(() => applyTheme("Vendetta")).not.toThrow();
    expect(document.documentElement.getAttribute("data-theme")).toBe("vendetta");
    expect(document.documentElement.getAttribute("data-mode")).toBe("dark");
  });

  it("still applies the default when storage reads are unavailable", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("Storage disabled", "SecurityError");
    });

    expect(loadTheme()).toBe(DEFAULT_THEME);
    expect(document.documentElement.getAttribute("data-theme")).toBe("midnight-cloud-8");
  });
});
