import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { STD_WORLD } from "@mark1russell7/coeval";
import { LANGUAGES } from "./languages.ts";
import { FLOW_SHAPES, LANGUAGE_SHAPES } from "./shapes.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

/** This function gives the ids of the languages that one source file defines. */
function languagesIn(file: string, text: string): string[] {
  const found = [...text.matchAll(/defineLanguage\(\{\s*name: "([^"]+)"/gu)].map((match) => match[1] as string);
  const syntax = /packages\/core\/src\/query-(\w+)-syntax\.ts$/u.exec(file);
  if (syntax !== null) found.push(syntax[1] as string);
  // A machine of the kernel that is not a composition of languages: the standard machine.
  for (const match of text.matchAll(/export const ([A-Z]+)_MACHINE: Machine = \{ world:/gu)) if (file.startsWith("packages/core/")) found.push((match[1] as string).toLowerCase());
  return found;
}

const sources = execFileSync("git", ["ls-files", "--", "packages/*/src/*.ts"], { cwd: root, encoding: "utf8" })
  .split("\n")
  .filter((file) => file !== "" && !/\.(?:test|test-support)\.ts$/u.test(file));
const inSource = [...new Set([...sources.flatMap((file) => languagesIn(file, readFileSync(join(root, file), "utf8"))), ...LANGUAGES.map((language) => language.id)])].sort();
const inRows = LANGUAGE_SHAPES.flatMap((row) => row.ids);

describe("the page of the shapes", () => {
  it("finds the languages of the repository", () => {
    expect(inSource).toEqual(expect.arrayContaining(["boundary", "cypher", "formula", "pipeline", "sql", "stats", "std", "workflow", "workflow-github"]));
    expect(languagesIn("packages/a/src/b.ts", 'const A = defineLanguage({\n  name: "new-one",')).toEqual(["new-one"]);
  });

  it("has a row for each language", () => {
    expect(inSource.filter((id) => !inRows.includes(id))).toEqual([]);
  });

  it("has no row for a language that is not there", () => {
    // The attribute trees are kinds of the standard world, thus they have no definition of their own.
    expect(STD_WORLD.kinds).toMatchObject({ panel: {}, box: {} });
    const here = LANGUAGE_SHAPES.filter((row) => "file" in row.source).flatMap((row) => row.ids);
    expect(here.filter((id) => id !== "attributes" && !inSource.includes(id))).toEqual([]);
    expect(new Set(inRows).size).toBe(inRows.length);
  });

  it("names a file that exists, and each shape has a language", () => {
    for (const { source } of LANGUAGE_SHAPES) if ("file" in source) expect(existsSync(join(root, source.file)), source.file).toBe(true);
    expect([...new Set(LANGUAGE_SHAPES.map((row) => row.shape))].sort()).toEqual(Object.keys(FLOW_SHAPES).sort());
  });
});
