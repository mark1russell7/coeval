import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateExpression } from "@mark1russell7/conventions";
import { describe, expect, it } from "vitest";
import { parseExpression, splitText } from "./index.ts";

// The gate of roadmap row W6. The conventions package has a second reader of GitHub expressions, for its rule of the
// runner peak. Since W8, the reader of this package is the profile GITHUB_SYNTAX of the syntax kit (D239). The conventions
// package keeps its reader, because the kernel brings 11.2 MB of dependencies (D240). Row W41 ends the copy with a package
// of the syntax kit with no dependencies. Until then, this test holds the two readers together: on each expression of the
// corpus and of the list, the two readers take the same texts.
const here = dirname(fileURLToPath(import.meta.url));
const yamlTexts = (folder: string): string[] =>
  readdirSync(folder)
    .filter((name) => /\.ya?ml$/.test(name))
    .sort()
    .map((name) => readFileSync(join(folder, name), "utf8"));
const CORPUS = [...yamlTexts(join(here, "..", "corpus", "template")), ...yamlTexts(join(here, "..", "..", "..", ".github", "workflows"))];

/** This function gives the source of each expression of a text. */
function sourcesOf(text: string): string[] {
  return (splitText(text) ?? []).flatMap((part) => ("source" in part ? [part.source.trim()] : []));
}

/** Expressions that the corpus does not have: each form of the grammar, and texts that are not expressions. */
const LIST = [
  "github.event_name == 'push'",
  "github.event.inputs['the-name']",
  "github.event.pull_request.head.sha",
  "fromJSON(steps.read.outputs.json).items[0].name",
  "github.event.commits.*.message",
  "!cancelled() && (success() || failure())",
  "format('{0}-{1}', github.workflow, github.ref)",
  "contains(github.event.head_commit.message, '[skip ci]')",
  "'it''s'",
  "-2.5 < 3",
  "null",
  "true || false",
  "a.b-c",
  "0xff",
  "1e3",
  "a ==",
  "(a",
  "a b",
  "'no end",
  "a $ b",
  "a[*]",
  "a.*.b['c']",
  "fromjson(x).items[0]",
  "a[0",
  "nofunction(1)",
  "True",
];

/**
 * The texts that the two readers take in different ways, each with its reason. A fix of a reader removes its text from this
 * list, and a new difference fails the test.
 */
// Conventions 0.66.0 removed the last 10 differences: the steps after a call, the hexadecimal and exponent forms,
// the refusal of `[*]` and the refusal of a function that GitHub does not have.
const KNOWN: Readonly<Record<string, string>> = {};

const takes = (text: string): { readonly conventions: boolean; readonly parser: boolean } => ({
  conventions: evaluateExpression(text, "push") !== undefined,
  parser: parseExpression(text).ok,
});

describe("the two readers of GitHub expressions (W6)", () => {
  const all = [...new Set([...CORPUS.flatMap(sourcesOf), ...LIST])];

  it("read a corpus of more than 100 expressions", () => {
    expect(all.length).toBeGreaterThan(100);
  });

  it("take the same texts, except the known differences", () => {
    const differ = Object.fromEntries(all.flatMap((text) => {
      const both = takes(text);
      return both.conventions === both.parser ? [] : [[text, both]];
    }));
    expect(Object.keys(differ).sort()).toEqual(Object.keys(KNOWN).sort());
  });
});
