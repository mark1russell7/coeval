import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BUILDER_COLORS, BUILDER_OPTIONAL } from "./index.tsx";

// The gate of the sheet of the builder. A host page gives each color, so the sheet has no palette: no hex color, no
// :root block and no dark block. The build copies the sheet with no change, and the module holds the same text.
const PACKAGE = join(import.meta.dirname, "../..");
const SHEET = readFileSync(join(PACKAGE, "src/builder/builder.css"), "utf8");
const RULES = SHEET.replace(/\/\*[\s\S]*?\*\//g, "");

/** The names of the custom properties that the sheet reads, without a fallback and with a fallback. */
function reads(css: string): { readonly bare: ReadonlySet<string>; readonly withFallback: ReadonlySet<string> } {
  const bare = new Set<string>(), withFallback = new Set<string>();
  for (const match of css.matchAll(/var\((--[\w-]+)\s*(,)?/g)) (match[2] === undefined ? bare : withFallback).add(match[1] ?? "");
  return { bare, withFallback };
}

/** The names of the custom properties that the sheet sets itself: the sizes in the root of the builder. */
function sets(css: string): ReadonlySet<string> {
  return new Set([...css.matchAll(/(?:^|[;{\s])(--[\w-]+)\s*:/g)].map((match) => match[1] ?? ""));
}

describe("the sheet of the builder", () => {
  it("has no hex color", () => {
    expect(RULES.match(/#[0-9a-f]{3,8}\b/gi) ?? []).toEqual([]);
  });

  it("has no :root block, no dark block and no theme block", () => {
    expect(RULES).not.toMatch(/:root/);
    expect(RULES).not.toMatch(/prefers-color-scheme/);
    expect(RULES).not.toMatch(/data-theme/);
    expect(RULES).not.toMatch(/color-scheme/);
  });

  it("sets only sizes: each custom property that it sets has a size value", () => {
    for (const match of RULES.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) expect(match[2], match[1]).toMatch(/^[\d.]+(?:rem|px)$/);
  });

  it("reads each color of BUILDER_COLORS, and each other bare name is a size that it sets", () => {
    const { bare } = reads(RULES);
    const own = sets(RULES);
    const unknown = [...bare].filter((name) => !own.has(name) && !BUILDER_COLORS.includes(name));
    expect(unknown).toEqual([]);
    expect(BUILDER_COLORS.filter((name) => !bare.has(name))).toEqual([]);
  });

  it("reads each optional name with a fallback", () => {
    const { bare, withFallback } = reads(RULES);
    const own = sets(RULES);
    expect([...withFallback].filter((name) => !own.has(name)).sort()).toEqual([...BUILDER_OPTIONAL].sort());
    expect(BUILDER_OPTIONAL.filter((name) => bare.has(name))).toEqual([]);
  });

  it("names each color and each optional name in the README and in the head of the sheet", () => {
    const readme = readFileSync(join(PACKAGE, "README.md"), "utf8");
    const head = /^\/\*[\s\S]*?\*\//.exec(SHEET)?.[0] ?? "";
    for (const name of [...BUILDER_COLORS, ...BUILDER_OPTIONAL]) {
      expect(readme, name).toContain(`\`${name}\``);
      expect(head, name).toMatch(new RegExp(`${name}\\b`));
    }
  });

  it("gives each root of a view classes that no other element uses", () => {
    // A root of a view has the class `wfb`. A part that uses a class of a root gets the style of the root, and the root gets the
    // style of the part. The figure of the run graph once had the class of the parts of an infix operation, and it became an
    // inline row of no width.
    const roots = new Set<string>();
    const uses = new Map<string, number>();
    for (const name of readdirSync(join(PACKAGE, "src/builder")).filter((file) => file.endsWith(".tsx") && !file.includes(".test."))) {
      const source = readFileSync(join(PACKAGE, "src/builder", name), "utf8");
      for (const match of source.matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\})/g)) {
        const classes = (match[1] ?? (match[2] ?? "").replace(/\$\{[^}]*\}/g, " ")).split(/\s+/).filter((one) => one.startsWith("wfb"));
        for (const one of classes) uses.set(one, (uses.get(one) ?? 0) + 1);
        if (classes.includes("wfb")) for (const one of classes) if (one !== "wfb") roots.add(one);
      }
    }
    expect(uses.get("wfb") ?? 0).toBeGreaterThanOrEqual(2);
    expect([...roots].filter((one) => uses.get(one) !== 1)).toEqual([]);
  });

  it("is the same text in the build, when a build exists", () => {
    const built = join(PACKAGE, "build/builder.css");
    if (existsSync(built)) expect(readFileSync(built, "utf8")).toBe(SHEET);
  });
});
