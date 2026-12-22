import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const SOURCE = new URL("./", import.meta.url);
const WORKFLOW = new URL("../../../.github/workflows/lean.yml", import.meta.url);
/** A value import or export of a file of this folder. A type leaves no code, thus the pattern skips `import type`. */
const VALUE_IMPORT = /^(?:import|export)(?! type\b)([^;]*?)from "\.\/([\w-]+\.ts)"/gm;

const read = (file: string): string => readFileSync(new URL(file, SOURCE), "utf8");

/** This function gives the names that `lean.test.ts` imports from the index as values. */
function comparedNames(test: string): string[] {
  const names = /^import \{([^}]*)\} from "\.\/index\.ts"/m.exec(test)?.[1] ?? "";
  return names.split(",").map((name) => name.trim()).filter((name) => name !== "" && !name.startsWith("type "));
}

/** This function gives the file that the index exports a name from. */
function homeOf(name: string, index: string): string {
  const found = [...index.matchAll(VALUE_IMPORT)].find(([, names]) => new RegExp(`\\b${name}\\b`).test(names ?? ""));
  if (found?.[2] === undefined) throw new Error(`The index has no export ${name} in a form that this test reads.`);
  return found[2];
}

/** This function gives each file that the first files reach by a value import. */
function closureOf(first: readonly string[]): string[] {
  const seen = new Set<string>();
  const open = [...first];
  for (let file = open.pop(); file !== undefined; file = open.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    for (const [, , next] of read(file).matchAll(VALUE_IMPORT)) if (next !== undefined) open.push(next);
  }
  return [...seen].sort();
}

/** This function gives the source files that the filter of the workflow names. */
function filteredFiles(workflow: string): string[] {
  return [...workflow.matchAll(/^ +packages\/core\/src\/([\w.-]+\.ts)$/gm)].map(([, file]) => file ?? "").sort();
}

describe("the filter of lean.yml (K290, D326)", () => {
  const names = comparedNames(read("lean.test.ts"));
  const closure = closureOf(names.map((name) => homeOf(name, read("index.ts"))));

  it("reads the names that the comparison imports", () => {
    expect(names).toContain("formulaMachine");
    expect(closure).toContain("formula.ts");
    expect(readdirSync(SOURCE)).toEqual(expect.arrayContaining(closure));
  });

  it("starts the Lean job for each file that the comparison runs, and for no other source file", () => {
    expect(filteredFiles(readFileSync(WORKFLOW, "utf8"))).toEqual([...closure, "lean.test.ts"].sort());
  });
});
