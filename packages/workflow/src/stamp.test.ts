import { describe, expect, test } from "vitest";
import { MANIFEST_FORMAT, catalogDiff, catalogHash, catalogOfManifest, catalogsOf, checkWorkflow, procedureKeysOf, startsHash, startsOf, withCatalogs, STARTS_FORMAT } from "./index.ts";

const entry = (path: readonly string[], input: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ path, input: { type: "object", ...input }, ...more });
const manifest = (...procedures: readonly unknown[]) => catalogOfManifest({ format: MANIFEST_FORMAT, procedures });

const CLONE = entry(["git", "clone"], { properties: { url: { type: "string" }, depth: { type: "integer" } }, required: ["url"] }, { effects: { idempotent: true } });
const PUT = entry(["store", "put"], { properties: { workspace: { type: "string", "x-workspace": "write" } } });
const BEFORE = manifest(CLONE, PUT, entry(["old", "gone"], {}));

const doc = (...calls: readonly string[][]) => ({
  type: "workflow",
  value: {
    name: "W",
    workspace: "w",
    triggers: [{ type: ["trigger", "manual"], value: {} }],
    jobs: { only: { type: "job", value: { steps: calls.map((path, index) => ({ type: "step", value: { id: `s${index}`, do: { type: ["procedure", ...path], value: {} } } })) } } },
  },
});

describe("the hashes of the catalogs", () => {
  test("the hash reads the facts of the check, not a description and not the claimed hash", () => {
    const told = catalogOfManifest({ format: MANIFEST_FORMAT, hash: "claimed", procedures: [{ ...CLONE, description: "Other words." }, PUT, entry(["old", "gone"], {})] });
    expect(catalogHash(told)).toBe(catalogHash(BEFORE));
    expect(catalogHash(BEFORE)).toMatch(/^[0-9a-f]{64}$/u);
    const changed = manifest(entry(["git", "clone"], { properties: { url: { type: "string" } }, required: ["url"] }), PUT, entry(["old", "gone"], {}));
    expect(catalogHash(changed)).not.toBe(catalogHash(BEFORE));
  });

  test("the hash of the starts does not depend on their order", () => {
    const events = [
      { event: "push", types: ["a", "b"] },
      { event: "issue", types: [] },
    ];
    const a = startsOf({ format: STARTS_FORMAT, events });
    const b = startsOf({ format: STARTS_FORMAT, events: [...events].reverse().map((event) => ({ ...event, types: [...event.types].reverse() })) });
    expect(startsHash(a)).toBe(startsHash(b));
    expect(startsHash(a)).not.toBe(startsHash(startsOf({ format: STARTS_FORMAT, events: events.slice(0, 1) })));
  });

  test("a document keeps the hashes of a save, and the check tells a changed catalog", () => {
    const hashes = { procedures: catalogHash(BEFORE), starts: "s-1" };
    const saved = withCatalogs(doc(["git", "clone"]), hashes);
    expect(catalogsOf(saved)).toEqual(hashes);
    expect(catalogsOf(doc())).toBeUndefined();
    const codes = (catalogs: Record<string, string>) => checkWorkflow(saved, { catalogs }).filter((issue) => issue.code.startsWith("catalog"));
    expect(codes(hashes)).toEqual([]);
    expect(codes({ procedures: "other", starts: "s-1" }).map((issue) => [issue.code, issue.level, issue.at.join("/")])).toEqual([["catalog-changed", "warning", "value/catalogs/procedures"]]);
    expect(codes({ starts: "s-2" }).map((issue) => issue.at.join("/"))).toEqual(["value/catalogs/starts"]);
    // A document with no hashes and a check with no hashes give no warning.
    expect(checkWorkflow(doc(["git", "clone"]), { catalogs: hashes }).filter((issue) => issue.code.startsWith("catalog"))).toEqual([]);
    expect(checkWorkflow(saved).filter((issue) => issue.code.startsWith("catalog"))).toEqual([]);
  });

  test("a field catalogs of a wrong form is an error", () => {
    for (const catalogs of [3, { procedures: 1 }, { other: "x" }]) {
      const bad = { ...doc(), value: { ...doc().value, catalogs } };
      expect(checkWorkflow(bad).map((issue) => issue.code)).toContain("catalogs");
    }
  });
});

describe("the changes of a catalog", () => {
  test("the keys of a workflow are the procedures of its steps, each one time", () => {
    expect(procedureKeysOf(doc(["git", "clone"], ["store", "put"], ["git", "clone"]))).toEqual(["git.clone", "store.put"]);
    expect(procedureKeysOf(null)).toEqual([]);
  });

  test("the diff names a removed, an added and a changed procedure with each change of its facts", () => {
    const after = manifest(
      entry(["git", "clone"], { properties: { url: { type: "string" }, depth: { type: "string" }, branch: { type: "string" } }, required: ["url", "branch"] }),
      entry(["store", "put"], { properties: { target: { type: "string", "x-workspace": "write" } } }),
      entry(["new", "one"], {}),
    );
    const changes = catalogDiff(BEFORE, after);
    expect(changes.map((change) => [change.key, change.kind])).toEqual([
      ["git.clone", "changed"],
      ["new.one", "added"],
      ["old.gone", "removed"],
      ["store.put", "changed"],
    ]);
    expect(changes[0]?.what).toEqual([
      "The procedure needs the inputs “branch”.",
      "The procedure has the new inputs “branch”.",
      "The input “depth” changed from integer to text.",
      "The procedure is not idempotent. A retry can repeat its effect.",
    ]);
    expect(changes[3]?.what).toEqual(["The procedure does not have the inputs “workspace”.", "The procedure has the new inputs “target”.", "The workspace inputs changed, thus the grants of the call changed."]);
  });

  test("the diff of the keys of a workflow gives only their changes, and the same catalog gives none", () => {
    const after = manifest(CLONE, PUT);
    expect(catalogDiff(BEFORE, after, procedureKeysOf(doc(["git", "clone"], ["old", "gone"])))).toEqual([
      { key: "old.gone", kind: "removed", what: ["The new catalog does not have this procedure. A step that calls it cannot run."] },
    ]);
    expect(catalogDiff(BEFORE, BEFORE)).toEqual([]);
  });
});
