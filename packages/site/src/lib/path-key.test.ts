import { describe, expect, it } from "vitest";
import { typed } from "@mark1russell7/coeval";
import { pathKey } from "./path-key.ts";
import { placeTypes } from "./types.ts";
import { SITE_MACHINE } from "../glyphs/Explorer.tsx";

describe("the key of a path", () => {
  it("is different for a key with a slash and for two keys", () => {
    expect(pathKey(["a/b"])).not.toBe(pathKey(["a", "b"]));
    expect(pathKey([])).not.toBe(pathKey([""]));
  });

  it("is equal for an index and for its text", () => {
    expect(pathKey(["children", 0])).toBe(pathKey(["children", "0"]));
  });

  it("keeps the type of a field with a slash apart from the type of a nested field", () => {
    const world = { ...SITE_MACHINE.world, kinds: { ...SITE_MACHINE.world.kinds, bag: { verbs: {}, parts: { shape: "map" } } } } as const;
    const doc = typed("bag", { "a/b": typed("number", 1), a: typed("bag", { b: typed("text", "x") }) });
    const { types } = placeTypes({ ...SITE_MACHINE, world }, doc, {});
    expect([types.get(pathKey(["a/b"])), types.get(pathKey(["a", "b"]))]).toEqual(["number", "text"]);
  });
});
