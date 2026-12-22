import type { World } from "@mark1russell7/coeval";
import { describe, expect, it } from "vitest";
import { SITE_WORLD } from "../glyphs/View.tsx";
import { links } from "./scope.ts";
import { NAMES } from "./programs.ts";

describe("references and their bindings", () => {
  it("links each reference to the earlier step with its name", () => {
    expect(links(SITE_WORLD, NAMES)).toEqual([
      { from: ["1", "0"], to: ["0"], name: "a" },
      { from: ["2", "0"], to: ["1"], name: "b" },
    ]);
  });

  it("does not link a reference to a later step", () => {
    const doc = { type: "seq", value: [{ type: "ref", value: ["names", "x"] }, { type: "number", value: 1, name: "x" }] };
    expect(links(SITE_WORLD, doc)).toEqual([]);
  });

  it("finds the binding in an outer sequence", () => {
    const doc = {
      type: "seq",
      value: [
        { type: "number", value: 2, name: "n" },
        { type: "seq", value: [{ type: "ref", value: ["names", "n"] }] },
      ],
    };
    expect(links(SITE_WORLD, doc)).toEqual([{ from: ["1", "0"], to: ["0"], name: "n" }]);
  });

  it("links the names of the clauses of handle to the handle, not to an earlier step with the name payload", () => {
    const doc = {
      type: "seq",
      value: [
        { type: "number", value: 1, name: "payload" },
        {
          type: "handle",
          value: {
            with: [{ op: "log", do: { type: "ref", value: ["names", "payload"] } }],
            return: { type: "ref", value: ["names", "result"] },
            body: { type: "ref", value: ["names", "payload"] },
          },
        },
      ],
    };
    expect(links(SITE_WORLD, doc)).toEqual([
      { from: ["1", "with", "0", "do"], to: ["1"], name: "payload" },
      { from: ["1", "return"], to: ["1"], name: "result" },
      { from: ["1", "body"], to: ["0"], name: "payload" },
    ]);
  });

  it("links the name last to the step before it", () => {
    const doc = { type: "seq", value: [{ type: "number", value: 1 }, { type: "number", value: 2 }, { type: "ref", value: ["names", "last"] }] };
    expect(links(SITE_WORLD, doc)).toEqual([{ from: ["2"], to: ["1"], name: "last" }]);
  });

  it("links a name of a kind of a host with its own scope rule", () => {
    const world: World = {
      ...SITE_WORLD,
      kinds: { ...SITE_WORLD.kinds, each: { verbs: {}, parts: { shape: "record", fields: { body: { shape: "term" } } }, scope: [{ names: { fixed: ["item"] }, in: [["body"]] }] } },
    };
    expect(links(world, { type: "each", value: { body: { type: "ref", value: ["names", "item"] } } })).toEqual([{ from: ["body"], to: [], name: "item" }]);
  });
});
