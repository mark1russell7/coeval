import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { STD_CAPS, evaluate, makeContext, type Json } from "@mark1russell7/coeval";
import { SITE_MACHINE } from "../glyphs/Explorer.tsx";
import { PAGE_DOCUMENTS, PROGRAMS, type Stated } from "./programs.ts";

const LEARN = new URL("../content/docs/learn/", import.meta.url);
const pageText = (page: string): string => readFileSync(new URL(`${page}.mdx`, LEARN), "utf8");

/** This function evaluates a document as a figure does, and gives its result in the form that a page states. */
function resultOf(doc: Json, names: Readonly<Record<string, Json>> = {}, caps: readonly string[] = STD_CAPS): Stated & { readonly effects: readonly string[] } {
  const run = evaluate(SITE_MACHINE, doc, makeContext(names, caps));
  const effects = run.effects.map((effect) => String(effect.kind));
  return run.result.ok ? { value: run.result.value as Json, effects } : { code: run.result.error.code, effects };
}

describe("the documents of the guide pages", () => {
  it.each(PAGE_DOCUMENTS.map((item) => [`${item.page}: ${item.name} ${JSON.stringify(item.names ?? {})}`, item] as const))("%s has the result that its page states", (_title, item) => {
    expect(resultOf(item.doc, item.names)).toEqual({ ...item.result, effects: item.effects ?? [] });
    expect(pageText(item.page)).toContain(item.says);
  });

  it("are each document that a page draws, thus no figure has a document without a stated result", () => {
    const drawn: string[] = [];
    for (const file of readdirSync(LEARN).filter((name) => name.endsWith(".mdx"))) {
      for (const found of pageText(file.replace(".mdx", "")).matchAll(/\bdoc=\{([^\n]*)\}/gu)) drawn.push(`${file.replace(".mdx", "")}: ${String(found[1])}`);
    }
    // A document in the page itself starts with a brace, thus it is not equal to a name of a constant.
    expect(drawn.sort()).toEqual(PAGE_DOCUMENTS.map((item) => `${item.page}: ${item.name}`).sort());
  });
});

describe("the starting documents of the playground", () => {
  it("have these results", () => {
    const found = Object.fromEntries(PROGRAMS.map((item) => [item.id, resultOf(item.doc, item.names, item.caps)]));
    expect(found).toEqual({
      add: { value: 14, effects: [] },
      names: { value: 30, effects: ["log"] },
      choice: { value: "big", effects: [] },
      effects: { value: { key: "total", value: 5 }, effects: ["log", "write", "log"] },
      pure: { code: "#CAP!", effects: [] },
      missing: { code: "#NAME?", effects: [] },
      tree: { value: { width: 300, children: [{ width: 280, children: [{ width: 300 }] }] }, effects: [] },
      alias: { value: 42, effects: [] },
    });
  });
});
