// The entry `/views` is for a browser page: it loads no engine and no module of Node.js.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

/** This function gives the modules that a file and its own imports load. A type import loads nothing. */
function loadedBy(file: string, seen = new Set<string>()): ReadonlySet<string> {
  if (seen.has(file)) return seen;
  seen.add(file);
  const text = readFileSync(new URL(file, import.meta.url), "utf8");
  for (const [, words = "", from = ""] of text.matchAll(/^(?:import|export)\s+([^;]*?)\s+from\s+"([^"]+)"/gmu)) {
    if (words.startsWith("type ")) continue;
    if (from.startsWith("./")) loadedBy(from, seen);
    else seen.add(from);
  }
  return seen;
}

it("loads only its two modules and small libraries", () => {
  expect([...loadedBy("./views.ts")].sort()).toEqual(["./run-blobs.ts", "./run-calls.ts", "./views.ts", "@mark1russell7/optional/read", "@mark1russell7/quantity"]);
  // The walk is not empty: the root entry loads the engine.
  expect(loadedBy("./index.ts")).toContain("./engine.ts");
});
