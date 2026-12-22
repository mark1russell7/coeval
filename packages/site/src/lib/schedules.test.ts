import { describe, expect, it } from "vitest";
import { context, schedule, type Json } from "@mark1russell7/coeval";
import { SITE_MACHINE } from "../glyphs/Explorer.tsx";
import { fourSchedules, type Column, type ScheduleId } from "./schedules.ts";

const input = (key: string): Json => ({ type: "ref", value: ["names", key] });
const cell = (key: string): Json => ({ type: "ref", value: ["world", key] });
const FORMULAS: Readonly<Record<string, Json>> = {
  d: { type: "multiply", value: [cell("c"), 2] },
  c: { type: "add", value: [input("a"), input("b")] },
  e: { type: "multiply", value: [input("a"), 10] },
};
const IDS: readonly ScheduleId[] = ["push", "pull", "demand", "once"];
const lit = (column: Column): readonly string[] => [...column.cells].filter(([, state]) => state.lit).map(([id]) => id);
const old = (column: Column): readonly string[] => [...column.cells].filter(([, state]) => state.old).map(([id]) => id);

describe("the four schedules", () => {
  it("starts with a value in each cell and each count at zero", () => {
    const { columns, demand } = fourSchedules(SITE_MACHINE, FORMULAS, { a: 2, b: 3 }).view();
    for (const id of IDS) {
      expect([...columns[id].cells].map(([name, state]) => [name, state.result.ok && state.result.value, state.count]).sort()).toEqual([["c", 5, 0], ["d", 10, 0], ["e", 20, 0]]);
      expect(columns[id].total).toBe(0);
    }
    expect(demand.evaluations).toBe(0);
  });

  it("puts each cell after the cells that it reads", () => {
    const { order } = fourSchedules(SITE_MACHINE, FORMULAS, { a: 2, b: 3 });
    expect(order.indexOf("c")).toBeLessThan(order.indexOf("d"));
  });

  it("computes other cells in each schedule, and each read gives the same value", () => {
    const four = fourSchedules(SITE_MACHINE, FORMULAS, { a: 2, b: 3 });
    const changed = four.change({ a: 3, b: 3 }).columns;
    expect(lit(changed.push)).toEqual(expect.arrayContaining(["c", "d", "e"]));
    for (const id of ["pull", "demand", "once"] as const) expect([lit(changed[id]).length, old(changed[id]).length]).toEqual([0, 3]);
    const read = four.read("d").columns;
    for (const id of IDS) expect(read[id].read?.result, id).toMatchObject({ ok: true, value: 12 });
    expect(IDS.map((id) => read[id].total)).toEqual([3, 2, 2, 3]);
    expect(old(read.demand)).toEqual(["e"]);
  });

  it("keeps the result of a reader under demand when its read has the same value", () => {
    const four = fourSchedules(SITE_MACHINE, FORMULAS, { a: 2, b: 3 });
    four.change({ a: 3, b: 2 });
    const { columns, demand } = four.read("d");
    expect(lit(columns.pull)).toEqual(["c", "d"]);
    expect(lit(columns.demand)).toEqual(["c"]);
    expect(demand).toMatchObject({ evaluations: 1 });
    expect(demand.reuses).toBeGreaterThan(0);
  });

  it("counts the work of the schedule of the kernel", () => {
    const four = fourSchedules(SITE_MACHINE, FORMULAS, { a: 2, b: 3 });
    const kernel = schedule(SITE_MACHINE, { context: context({ names: { a: 2, b: 3 } }) });
    for (const [id, doc] of Object.entries(FORMULAS)) kernel.set(id, doc);
    for (const id of Object.keys(FORMULAS)) kernel.read(id);
    const first = kernel.counts.evaluations;
    for (const [a, b, id] of [[3, 3, "d"], [4, 2, "d"], [4, 2, "e"], [4, 5, "e"], [4, 5, "d"]] as const) {
      kernel.changeData(context({ names: { a, b } }));
      const { demand, columns } = (four.change({ a, b }), four.read(id));
      expect(columns.demand.read?.result).toEqual(kernel.read(id));
      expect(demand.evaluations).toBe(kernel.counts.evaluations - first);
      expect(columns.demand.total).toBe(demand.evaluations);
    }
  });
});
