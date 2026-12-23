import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TOKENS } from "./tokens.ts";

const SRC = new URL("../", import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, SRC), "utf8");
const DIAGRAMS = read("styles/diagrams.css");
const TOKEN_FILE = read("styles/tokens.css");

/** The custom properties of the first block of a selector. */
function block(css: string, selector: string): Record<string, string> {
  const at = css.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  const body = css.slice(at + selector.length + 2, css.indexOf("}", at));
  return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name = "", value = ""]) => [name, value.trim()]));
}

const LIGHT = { ...block(TOKEN_FILE, ":root"), ...block(DIAGRAMS, ":root") };
const THEMES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  light: LIGHT,
  dark: { ...LIGHT, ...block(TOKEN_FILE, ':root[data-theme="dark"]'), ...block(DIAGRAMS, ':root[data-theme="dark"]') },
};

/** The hex color of a token, through each var() that it names. */
function hex(theme: Readonly<Record<string, string>>, token: string): string {
  const value = theme[token] ?? "";
  const next = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
  if (next !== undefined) return hex(theme, next);
  expect(value, token).toMatch(/^#[0-9a-f]{6}$/i);
  return value;
}

/** The three linear channels of a hex color. */
function linear(color: string): readonly [number, number, number] {
  const channel = (at: number): number => {
    const c = Number.parseInt(color.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return [channel(1), channel(3), channel(5)];
}

/** The place of a color in OKLab. */
function oklab(color: string): readonly [number, number, number] {
  const [r, g, b] = linear(color);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

/** The distance of two colors in OKLab, times 100. Two colors below 10 look almost the same in a small mark. */
function distance(a: string, b: string): number {
  const [p, q] = [oklab(a), oklab(b)];
  return 100 * Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

/** The WCAG contrast of two colors. */
function contrast(a: string, b: string): number {
  const luminance = (color: string): number => {
    const [r, g, bl] = linear(color);
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** The color of a ground: a hex color, or `color-mix` of a token with another token. */
function ground(theme: Readonly<Record<string, string>>, token: string): string {
  const mix = /^color-mix\(in srgb, var\((--[\w-]+)\) (\d+)%, var\((--[\w-]+)\)\)$/.exec(theme[token] ?? "");
  return mix === null ? hex(theme, token) : mixed(hex(theme, mix[1] ?? ""), hex(theme, mix[3] ?? ""), Number(mix[2]) / 100);
}

/** The mix of two hex colors in sRGB, with a part of the first color. */
function mixed(a: string, b: string, part: number): string {
  const channel = (at: number): string =>
    Math.round(Number.parseInt(a.slice(at, at + 2), 16) * part + Number.parseInt(b.slice(at, at + 2), 16) * (1 - part)).toString(16).padStart(2, "0");
  return `#${channel(1)}${channel(3)}${channel(5)}`;
}

/** The colors of a small text, and the grounds that a text can have. */
const INKS = ["--color-ink", "--color-ink-secondary", "--color-ink-muted", "--color-accent", "--color-accent-strong", "--color-mark", "--status-good-ink", "--status-warning-ink", "--status-critical-ink"];
const GROUNDS = ["--color-page", "--color-surface", "--color-surface-sunken", "--color-accent-wash", "--color-mark-wash", "--ce-derive-wash", "--ce-run-wash", "--ce-current-wash"];
/** These two tokens are the edge and the ground of a card. No text has them. */
const EDGES = new Set(["--ce-current", "--ce-selected"]);

/** The tokens that this rule keeps apart from each other token: the four states, and the names, which are blue. */
const APART = ["--ce-answer", "--ce-current", "--ce-selected", "--ce-reached", "--ce-names"];

/** The near pairs from before this rule. Their shapes and their labels differ. The list can only get shorter. */
const NEAR = new Set(["dark --ce-names --ce-caps"]);

describe("the color tokens of the diagrams", () => {
  it("each have one row with a meaning in the glyph key", () => {
    const declared = Object.keys(block(DIAGRAMS, ":root")).filter((name) => !name.endsWith("-wash"));
    expect(TOKENS.map((entry) => entry.token).toSorted()).toEqual(declared.toSorted());
    expect(new Set(TOKENS.map((entry) => entry.meaning)).size).toBe(TOKENS.length);
    expect(new Set(TOKENS.map((entry) => entry.look)).size).toBe(TOKENS.length);
  });

  it("have the same dark values in the two dark blocks", () => {
    const system = DIAGRAMS.slice(DIAGRAMS.indexOf("@media (prefers-color-scheme: dark)"));
    expect(block(system, ':root:not([data-theme="light"])')).toEqual(block(DIAGRAMS, ':root[data-theme="dark"]'));
  });

  it.each(Object.keys(THEMES))("keep the states and the names apart from each other color in the %s theme", (name) => {
    const theme = THEMES[name] ?? {};
    const near: string[] = [];
    for (const token of APART) {
      for (const { token: other } of TOKENS) {
        // One move and the node that it reaches have one color, and the shape tells them apart.
        const pair = [token, other];
        if (token === other || (pair.includes("--ce-reached") && pair.includes("--ce-move"))) continue;
        if (distance(hex(theme, token), hex(theme, other)) < 10 && !NEAR.has(`${name} ${token} ${other}`)) near.push(`${token} ${other}`);
      }
    }
    expect(near).toEqual([]);
  });

  it.each(Object.keys(THEMES))("have a contrast of 3 or more on the surface in the %s theme", (name) => {
    const theme = THEMES[name] ?? {};
    const low = TOKENS.filter(({ token }) => contrast(hex(theme, token), hex(theme, "--color-surface")) < 3);
    expect(low.map((entry) => entry.token)).toEqual([]);
  });
});

describe("the contrast of a text", () => {
  it.each(Object.keys(THEMES))("is 4.5 or more for each color of a text on each ground in the %s theme", (name) => {
    const theme = THEMES[name] ?? {};
    const parts = TOKENS.map((entry) => entry.token).filter((token) => !EDGES.has(token));
    const low: string[] = [];
    for (const token of new Set([...INKS, ...parts])) {
      const color = hex(theme, token);
      for (const under of GROUNDS) if (contrast(color, ground(theme, under)) < 4.5) low.push(`${token} on ${under}`);
    }
    // The name of a part is also on a ground with 14 % of its own color.
    for (const token of ["--ce-names", "--ce-focus", "--ce-world", "--ce-event", "--ce-caps"]) {
      const color = hex(theme, token);
      if (contrast(color, mixed(color, hex(theme, "--color-surface"), 0.14)) < 4.5) low.push(`${token} on its own color`);
    }
    expect(low).toEqual([]);
  });

  it("does not go down by an opacity or by the color of a line", () => {
    // A disabled control has no rule of contrast. The other names are lines, arrows and marks with no text.
    const free = /:disabled|^(?:from|to)$|\.cv-arrow-(?:ref|move)$|\.ce-context-glyph\[data-off/;
    const wrong: string[] = [];
    for (const file of ["styles/diagrams.css", "styles/glyphs.css", "styles/theme.css"]) {
      for (const [, selector = "", body = ""] of read(file).replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (/(?:^|[\s;])(?:opacity:\s*0?\.\d|color:\s*var\(--color-rule)/.test(body) && !free.test(selector.trim())) wrong.push(selector.trim());
      }
    }
    for (const folder of ["components/", "glyphs/"]) {
      for (const file of readdirSync(new URL(folder, SRC), "utf8")) {
        // The path of a picture can have an opacity. A group and a box can hold a text.
        if (/\.(tsx|astro)$/.test(file) && /<(?!path)\w+[^<]*\sopacity[=:]/.test(read(folder + file))) wrong.push(file);
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe("the accent blue", () => {
  it("is only on controls and on the marks of the key, thus blue in a picture is a name", () => {
    const controls = /:focus|\.ce-btn|input|summary|\.cv-key|\.cv-link|\.ce-check/;
    const wrong: string[] = [];
    for (const file of ["styles/diagrams.css", "styles/glyphs.css"]) {
      for (const [, selector = "", body = ""] of read(file).replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (body.includes("--color-accent") && !controls.test(selector)) wrong.push(selector.trim());
      }
    }
    for (const folder of ["components/", "glyphs/"]) {
      for (const file of readdirSync(new URL(folder, SRC), "utf8")) {
        if (/\.(tsx|astro)$/.test(file) && read(folder + file).includes("--color-accent")) wrong.push(file);
      }
    }
    expect(wrong).toEqual([]);
  });
});
