// @vitest-environment jsdom

import { readFileSync } from "node:fs";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const globalsCss = readFileSync("src/styles/globals.css", "utf8");
let globalsStyle: HTMLStyleElement;

beforeEach(() => {
  globalsStyle = document.createElement("style");
  globalsStyle.textContent = globalsCss;
  document.head.append(globalsStyle);
});

afterEach(() => {
  cleanup();
  globalsStyle.remove();
});

describe("native control targets", () => {
  it("applies the desktop control-height token through the real shared cascade", () => {
    render(
      <>
        <button type="button">Retry</button>
        <input aria-label="Native input" />
        <select aria-label="Native select" />
        <textarea aria-label="Native textarea" />
      </>,
    );

    const controls = [
      screen.getByRole("button", { name: "Retry" }),
      screen.getByRole("textbox", { name: "Native input" }),
      screen.getByRole("combobox", { name: "Native select" }),
      screen.getByRole("textbox", { name: "Native textarea" }),
    ];

    for (const control of controls) {
      expect(control.className).toBe("");
      expect(window.getComputedStyle(control).minHeight).toBe("32px");
    }
  });
});
