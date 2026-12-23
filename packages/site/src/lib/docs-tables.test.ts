import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const docs = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "docs");
const files = readdirSync(docs).filter((file) => file.endsWith(".md"));

/**
 * This function gives each line of a Markdown text that breaks a table. Such a line is between two table rows and is
 * not a row, or it holds the source of a function. A text edit with a function as the new text writes that source.
 */
function brokenLines(text: string): string[] {
  const lines = text.split("\n");
  let fenced = false;
  const broken: string[] = [];
  for (const [index, line] of lines.entries()) {
    if (line.startsWith("```")) fenced = !fenced;
    if (fenced) continue;
    const row = (at: number): boolean => (lines[at] ?? "").startsWith("|");
    if (/^\(?[\w, ]*\)?\s*=>/u.test(line) || (!row(index) && line.trim() !== "" && row(index - 1) && row(index + 1))) {
      broken.push(`${index + 1}: ${line}`);
    }
  }
  return broken;
}

describe("the tables of the docs", () => {
  it("finds a line of function source and a line that splits a table", () => {
    expect(brokenLines(["| A |", "() => a + b", "| B |"].join("\n"))).toEqual(["2: () => a + b"]);
    expect(brokenLines(["| A |", "text", "| B |"].join("\n"))).toEqual(["2: text"]);
    expect(brokenLines(["| A |", "", "text", "", "```", "() => 1", "```"].join("\n"))).toEqual([]);
  });

  it.each(files)("%s: has no broken table line", (file) => {
    expect(brokenLines(readFileSync(join(docs, file), "utf8"))).toEqual([]);
  });
});
