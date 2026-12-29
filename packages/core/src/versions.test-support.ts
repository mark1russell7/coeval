import { err, ok, type Result } from "@mark1russell7/optional";
import * as fc from "fast-check";
import type { ChangeAlgebra, VersionStep } from "./versions.ts";

/* The algebra of the tests: a document is a record of numbers. A change sets or removes one key. */

export type Doc = Readonly<Record<string, number>>;
export type Change = { readonly op: "set"; readonly key: string; readonly value: number } | { readonly op: "remove"; readonly key: string };
export type Problem = { readonly key: string; readonly text: string };

const has = (doc: Doc, key: string): boolean => Object.hasOwn(doc, key);

export const records: ChangeAlgebra<Doc, Change, Problem> = {
  empty: () => ({}),
  diff: (before, after) => {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    const out: Change[] = [];
    for (const key of keys) {
      if (!has(after, key)) out.push({ op: "remove", key });
      else if (!has(before, key) || before[key] !== after[key]) out.push({ op: "set", key, value: after[key]! });
    }
    return out;
  },
  apply: (doc, changes): Result<Doc, readonly Problem[]> => {
    const next: Record<string, number> = { ...doc };
    for (const change of changes) {
      if (change.op === "remove") {
        if (!has(next, change.key)) return err([{ key: change.key, text: "removes an unknown key" }]);
        delete next[change.key];
      } else next[change.key] = change.value;
    }
    return ok(next);
  },
  read: (data): Result<Doc, readonly Problem[]> => {
    if (typeof data !== "object" || data === null || Array.isArray(data)) return err([{ key: "", text: "is not a record" }]);
    const bad = Object.entries(data).filter(([, value]) => typeof value !== "number" || !Number.isFinite(value));
    return bad.length > 0 ? err(bad.map(([key]) => ({ key, text: "is not a finite number" }))) : ok(data as Doc);
  },
  changeText: (change, before) => (change.op === "remove" ? `remove ${change.key}` : has(before, change.key) ? `change ${change.key} to ${change.value}` : `add ${change.key} = ${change.value}`),
  problemText: (problem) => `${problem.key} ${problem.text}`,
  isChange: (value) => typeof value === "object" && value !== null && ((value as { op?: unknown }).op === "set" || (value as { op?: unknown }).op === "remove"),
};

export const docArb: fc.Arbitrary<Doc> = fc.dictionary(fc.constantFrom("a", "b", "c", "d", "e"), fc.integer({ min: -9, max: 9 }), { maxKeys: 5 });

/** The version steps of a list of documents: version n holds the changes from document n - 1 to document n. */
export function stepsOf(docs: readonly Doc[]): VersionStep<Change>[] {
  let before: Doc = records.empty();
  return docs.map((doc, n) => {
    const step = { version: n + 1, changes: records.diff(before, doc) };
    before = doc;
    return step;
  });
}
