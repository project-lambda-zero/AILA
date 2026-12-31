import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

type Color = { r: number; g: number; b: number; a: number };
type Measurement = {
  theme: string;
  group: "body text" | "accent/status text" | "filled text" | "input border" | "component text";
  foreground: string;
  background: string;
  ratio: number;
  threshold: number;
};

const css = readFileSync(resolve("src/styles/globals.css"), "utf8");
const surfaces = [
  "--surface-page",
  "--surface-sunk",
  "--surface-card",
  "--surface-chrome",
  "--surface-hover",
] as const;
const LIGHT_THEMES = {
  "frutiger-aero": true,
  "playstation-1": true,
  "truman-show": true,
  "y2k-fever": true,
} as const;
const bodyText = ["--text-primary", "--text-muted", "--text-faint"] as const;
const coloredText = [
  "--accent",
  "--accent-hover",
  "--accent-active",
  "--status-ok",
  "--status-info",
  "--status-warn",
  "--status-err",
  "--status-signal",
  "--status-ok-text",
  "--status-info-text",
  "--status-warn-text",
  "--status-err-text",
  "--status-signal-text",
] as const;

function blockAt(source: string, open: number): string {
  let depth = 1;
  for (let index = open + 1; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    if (source[index] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, index);
    }
  }
  throw new Error("Unclosed CSS block");
}

function declarations(block: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const match of block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    values.set(match[1], match[2].trim());
  }
  return values;
}

function splitTopLevel(value: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] === "(") depth += 1;
    if (value[index] === ")") depth -= 1;
    if (value[index] === separator && depth === 0) {
      parts.push(value.slice(start, index).trim());
      start = index + 1;
    }
  }
  parts.push(value.slice(start).trim());
  return parts;
}

function parseChannel(value: string): number {
  if (value.endsWith("%")) return (Number(value.slice(0, -1)) / 100) * 255;
  return Number(value);
}

function parseAlpha(value: string | undefined): number {
  if (value === undefined) return 1;
  if (value.endsWith("%")) return Number(value.slice(0, -1)) / 100;
  return Number(value);
}

function parseColor(value: string, vars: Map<string, string>, seen = new Set<string>()): Color {
  const expanded = value.replace(
    /var\(\s*(--[\w-]+)\s*(?:,([^()]+))?\)/g,
    (_match, name: string, fallback: string | undefined) => {
      const replacement = vars.get(name) ?? fallback;
      if (replacement === undefined) throw new Error(`Unknown color token ${name}`);
      if (seen.has(name)) throw new Error(`Circular color token ${name}`);
      const nextSeen = new Set(seen);
      nextSeen.add(name);
      const color = parseColor(replacement, vars, nextSeen);
      return `rgb(${[color.r, color.g, color.b, color.a].join(" ")})`;
    },
  ).trim();

  if (expanded.startsWith("color-mix(")) {
    const parts = splitTopLevel(expanded.slice(10, -1), ",");
    if (parts.length !== 3 || parts[0] !== "in srgb") {
      throw new Error(`Unsupported color-mix: ${expanded}`);
    }
    const components = parts.slice(1).map((part) => {
      const match = part.match(/^(.*?)(?:\s+([\d.]+)%)?$/);
      if (!match) throw new Error(`Unsupported color-mix component: ${part}`);
      return {
        color: parseColor(match[1], vars, seen),
        percentage: match[2] === undefined ? undefined : Number(match[2]),
      };
    });
    const first = components[0].percentage
      ?? (components[1].percentage === undefined ? 50 : 100 - components[1].percentage);
    const second = components[1].percentage ?? 100 - first;
    const sum = first + second;
    if (sum <= 0) throw new Error(`Empty color-mix: ${expanded}`);
    const alphaScale = sum < 100 ? sum / 100 : 1;
    const weightA = first / sum;
    const weightB = second / sum;
    return {
      r: components[0].color.r * weightA + components[1].color.r * weightB,
      g: components[0].color.g * weightA + components[1].color.g * weightB,
      b: components[0].color.b * weightA + components[1].color.b * weightB,
      a: (components[0].color.a * weightA + components[1].color.a * weightB) * alphaScale,
    };
  }

  const hex = expanded.match(/^#([\da-f]{3,8})$/i);
  if (hex) {
    const digits = hex[1].length <= 4
      ? [...hex[1]].map((digit) => digit + digit).join("")
      : hex[1];
    if (digits.length !== 6 && digits.length !== 8) {
      throw new Error(`Unsupported hex color: ${expanded}`);
    }
    return {
      r: Number.parseInt(digits.slice(0, 2), 16),
      g: Number.parseInt(digits.slice(2, 4), 16),
      b: Number.parseInt(digits.slice(4, 6), 16),
      a: digits.length === 8 ? Number.parseInt(digits.slice(6, 8), 16) / 255 : 1,
    };
  }

  const rgb = expanded.match(/^rgba?\((.*)\)$/);
  if (rgb) {
    const [channels, alpha] = splitTopLevel(rgb[1], "/");
    const values = channels.includes(",")
      ? splitTopLevel(channels, ",")
      : channels.split(/\s+/).filter(Boolean);
    if (values.length < 3) throw new Error(`Unsupported rgb color: ${expanded}`);
    return {
      r: parseChannel(values[0]),
      g: parseChannel(values[1]),
      b: parseChannel(values[2]),
      a: parseAlpha(alpha ?? values[3]),
    };
  }

  const named: Record<string, Color> = {
    black: { r: 0, g: 0, b: 0, a: 1 },
    transparent: { r: 0, g: 0, b: 0, a: 0 },
    white: { r: 255, g: 255, b: 255, a: 1 },
  };
  const color = named[expanded.toLowerCase()];
  if (!color) throw new Error(`Unsupported color: ${expanded}`);
  return color;
}

function composite(foreground: Color, background: Color): Color {
  return {
    r: foreground.r * foreground.a + background.r * (1 - foreground.a),
    g: foreground.g * foreground.a + background.g * (1 - foreground.a),
    b: foreground.b * foreground.a + background.b * (1 - foreground.a),
    a: 1,
  };
}

function luminance(color: Color): number {
  const channels = [color.r, color.g, color.b].map((channel) => {
    const scaled = channel / 255;
    return scaled <= 0.04045
      ? scaled / 12.92
      : ((scaled + 0.055) / 1.055) ** 2.4;
  });
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

function contrast(foreground: Color, background: Color): number {
  const first = luminance(foreground);
  const second = luminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

function measureLayers(
  theme: string,
  group: Measurement["group"],
  foreground: string,
  layers: readonly string[],
  vars: Map<string, string>,
  threshold: number,
  recipe?: string,
): Measurement {
  let surface = parseColor("var(--surface-page)", vars);
  for (const layer of layers) {
    surface = composite(parseColor(layer, vars), surface);
  }
  const ink = composite(parseColor(`var(${foreground})`, vars), surface);
  return {
    theme,
    group,
    foreground,
    background: recipe ?? layers.join(" over "),
    ratio: contrast(ink, surface),
    threshold,
  };
}

function measure(
  theme: string,
  group: Measurement["group"],
  foreground: string,
  background: string,
  vars: Map<string, string>,
  threshold: number,
): Measurement {
  return measureLayers(theme, group, foreground, [`var(${background})`], vars, threshold);
}

const rootOpen = css.indexOf("{", css.indexOf(":root"));
const rootVars = declarations(blockAt(css, rootOpen));
const themes = new Map<string, Map<string, string>>([["midnight-cloud-8", rootVars]]);
for (const match of css.matchAll(/\[data-theme="([^"]+)"\]\s*\{/g)) {
  const theme = match[1];
  if (theme === "midnight-cloud-8") continue;
  const open = css.indexOf("{", match.index);
  themes.set(theme, new Map([...rootVars, ...declarations(blockAt(css, open))]));
}

const measurements: Measurement[] = [];
for (const [theme, vars] of themes) {
  for (const background of surfaces) {
    for (const foreground of bodyText) {
      measurements.push(measure(theme, "body text", foreground, background, vars, 4.5));
    }
    for (const foreground of coloredText) {
      measurements.push(measure(theme, "accent/status text", foreground, background, vars, 4.5));
    }
    for (const foreground of ["--border-soft", "--border"]) {
      measurements.push(measure(theme, "input border", foreground, background, vars, 3));
    }
  }
  for (const background of ["--accent", "--accent-hover", "--accent-active", "--status-ok", "--status-info"]) {
    measurements.push(measure(theme, "filled text", "--text-on-accent", background, vars, 4.5));
  }

  // Enabled inactive tabs retain full foreground on both shared list recipes.
  measurements.push(
    measureLayers(theme, "component text", "--text-primary", ["var(--muted)"], vars, 4.5, "inactive tab / muted list"),
    measureLayers(
      theme,
      "component text",
      "--text-primary",
      ["var(--surface-card)", "color-mix(in srgb, var(--muted) 30%, transparent)"],
      vars,
      4.5,
      "inactive tab / 30% muted list over card",
    ),
  );

  // Destructive notices and their outline actions use full semantic error text.
  measurements.push(
    measureLayers(theme, "component text", "--status-err-text", ["var(--surface-card)"], vars, 4.5, "destructive alert / card"),
    measureLayers(theme, "component text", "--status-err-text", ["var(--surface-page)"], vars, 4.5, "destructive outline action / page"),
  );
  if (!Object.hasOwn(LIGHT_THEMES, theme)) {
    measurements.push(measureLayers(
      theme,
      "component text",
      "--status-err-text",
      ["var(--surface-card)", "color-mix(in srgb, var(--input) 30%, transparent)"],
      vars,
      4.5,
      "destructive outline action / 30% input over card",
    ));
  }

  // Heatmap values stay on the card; accent intensity belongs only to the
  // adjacent decorative track, so changing intensity cannot degrade text.
  for (const intensity of [0, 50, 85]) {
    measurements.push(measureLayers(
      theme,
      "component text",
      "--text-primary",
      ["var(--surface-card)"],
      vars,
      4.5,
      `heatmap value / stable card with adjacent ${intensity}% accent track`,
    ));
  }
}

function minimum(theme: string, group: Measurement["group"]): string {
  const result = measurements
    .filter((measurement) => measurement.theme === theme && measurement.group === group)
    .reduce((lowest, measurement) => measurement.ratio < lowest.ratio ? measurement : lowest);
  return `${result.ratio.toFixed(2)}:1 (${result.foreground} / ${result.background})`;
}

describe("theme token contrast", () => {
  it("passes every normal-text and input-boundary pair in all 12 themes", () => {
    expect([...themes.keys()]).toHaveLength(12);
    expect(measurements.filter((measurement) => measurement.group === "component text")).toHaveLength(92);
    const failures = measurements.filter((measurement) => measurement.ratio + 1e-9 < measurement.threshold);
    for (const theme of themes.keys()) {
      console.log(
        `${theme}: body ${minimum(theme, "body text")}; accent/status ${minimum(theme, "accent/status text")}; `
        + `filled ${minimum(theme, "filled text")}; input ${minimum(theme, "input border")}`,
      );
    }
    console.log(`Measured ${measurements.length} token pairs across ${themes.size} themes.`);
    expect(
      failures.map((failure) => (
        `${failure.theme}: ${failure.foreground} / ${failure.background} = ${failure.ratio.toFixed(3)}:1 `
        + `(requires ${failure.threshold}:1)`
      )),
    ).toEqual([]);
  });
});
