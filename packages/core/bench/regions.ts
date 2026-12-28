/*
 * The speed gate of the regions of generated JavaScript (PLAN.REGION, D316).
 *
 *   node packages/core/bench/regions.ts                              the gate
 *   node packages/core/bench/regions.ts child <arm> <index of part>  one arm of one hot part, for the fresh runner
 *
 * Each case is a hot pure part: a formula document that a host evaluates many times with other names. The two arms
 * evaluate the same document with the same names. The arm `closures` is the plan without the option `regions`. The arm
 * `regions` has `jsRegions`. The claim of each case is a limit of the ratio `regions / closures`. The two arms are in
 * one run on one machine, thus the claim does not depend on the machine. The A/A pair (closures, closures) gives the noise.
 * Each limit is approximately two times the ratio of the first two CI jobs, thus the gate finds the loss of half of the gain.
 *
 * Each case also has a pair of compilations, with no limit. Its times tell after how many evaluations the region repays
 * its compilation.
 *
 * `paths.ts` starts the gate after its table, in each job of the workflow `bench.yml`. A block or a no read fails the job.
 * The variable `GATE_RECORD_DIR` names the folder of the gate record. Without it, the gate writes no record.
 */
import { appendFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { timeArm } from "@mark1russell7/rigor-bench";
import { freshRun } from "@mark1russell7/rigor-bench/fresh";
import { median } from "@mark1russell7/rigor-statistics";
import { type Context, type Machine, type Plan, type RegionCompiler, context, formulaMachine, jsRegions, prepare } from "../src/index.ts";
import { closeGate, type GateName, limitReads } from "./limit-gate.ts";
import { SAMPLES, TARGET_MS } from "./settings.ts";

/** One hot pure part: its document, the names of its evaluations, and the limit of the ratio `regions / closures`. */
export interface HotPart {
  readonly name: string;
  readonly doc: unknown;
  readonly names: readonly Readonly<Record<string, unknown>>[];
  readonly limit: number;
}

const ref = (...path: readonly (string | number)[]): unknown => ({ type: "ref", value: ["names", ...path] });
const op = (name: string, ...args: unknown[]): unknown => ({ type: ["ops", name], value: args });
const when = (test: unknown, then: unknown, other: unknown): unknown => ({ type: "if", value: { test, then, else: other } });

const OPS = {
  add: (a: number, b: number) => a + b,
  sub: (a: number, b: number) => a - b,
  mul: (a: number, b: number) => a * b,
  gt: (a: number, b: number) => a > b,
  eq: (a: unknown, b: unknown) => a === b,
};

const machine: Machine = formulaMachine({ ops: OPS, pure: true });

/** The orders of the case of the price and of the rules. The evaluations take them in turn, thus each branch runs. */
const ORDERS = Array.from({ length: 8 }, (_, n) => ({
  price: 10 + n,
  count: 1 + (n % 5),
  rate: 0.05 * n,
  member: n % 2 === 0,
  region: n % 3 === 0 ? "north" : "south",
  row: { weight: n / 2, cells: [{ value: n }, { value: n * 2 }] },
}));

const total = op("mul", ref("price"), ref("count"));

/** The hot pure parts of the gate, from the smallest formula to a formula of approximately 60 documents. */
export const PARTS: readonly HotPart[] = [
  { name: "a sum of two names", doc: op("add", ref("price"), ref("count")), names: ORDERS, limit: 0.7 },
  {
    name: "a price with a discount",
    doc: when(op("gt", total, 40), op("sub", total, op("mul", total, ref("rate"))), op("add", total, 5)),
    names: ORDERS,
    limit: 0.4,
  },
  {
    name: "a rule with and, or and texts",
    doc: {
      type: "or",
      value: [
        { type: "and", value: [ref("member"), op("eq", ref("region"), "north"), op("gt", ref("count"), 2)] },
        { type: "and", value: [op("eq", ref("region"), "south"), op("gt", total, 20)] },
      ],
    },
    names: ORDERS,
    limit: 0.4,
  },
  { name: "paths of three and four steps", doc: op("add", op("mul", ref("row", "weight"), 3), op("add", ref("row", "cells", 0, "value"), ref("row", "cells", 1, "value"))), names: ORDERS, limit: 0.55 },
  {
    name: "a sum of 20 products",
    doc: Array.from({ length: 20 }, (_, n) => op("mul", ref(n % 2 === 0 ? "price" : "count"), n + 1)).reduce((sum, each) => op("add", sum, each)),
    names: ORDERS,
    limit: 0.2,
  },
];

/** The rounds of the gate. An interval of the level 0.95 needs 6 rounds or more. */
export const REGION_ROUNDS = 8;

export type ArmName = "closures" | "regions";

/** This function compiles a hot part for one arm. A test gives a compiler of regions of its own. */
export function planOf(arm: ArmName, part: HotPart, regions: RegionCompiler = jsRegions): Plan {
  return prepare(machine, part.doc, { declaredType: "lit", ...(arm === "regions" ? { regions } : {}) });
}

/** This function gives the evaluation of one arm of a hot part. Each call takes the next names. */
export function evaluationOf(arm: ArmName, part: HotPart): () => unknown {
  const plan = planOf(arm, part);
  const contexts: readonly Context[] = part.names.map((names) => context({ names }));
  let turn = 0;
  return () => {
    turn = turn + 1 === contexts.length ? 0 : turn + 1;
    return plan.evaluate(contexts[turn]);
  };
}

/** The text of the results of one arm for each of its names. The fresh runner compares the text of the two arms. */
export function resultsOf(arm: ArmName, part: HotPart): string {
  const plan = planOf(arm, part);
  return JSON.stringify(part.names.map((names) => plan.evaluate(context({ names }))));
}

/** The name of the gate in its record and in the summary of the job. */
export const REGION_GATE: GateName = { id: "generated-code", title: "Generated code gate" };

/** The suffix of the case of a compilation. */
const COMPILE = ", its compilation";

/** This function runs the gate, and prints one line for each hot part. The result is `true` when each part is within its limit. */
export async function regionGate(rounds: number, run: string, flags: readonly string[] = []): Promise<boolean> {
  const file = fileURLToPath(import.meta.url);
  const arm = (id: ArmName) => ({ id, command: [process.execPath, ...flags, file, "child", id] });
  const job = Number(run);
  const cases = PARTS.flatMap((part) => [part.name, `${part.name}${COMPILE}`]);
  const fresh = await freshRun({
    base: arm("closures"),
    candidates: [arm("regions")],
    cases,
    rounds,
    roundOffset: Number.isInteger(job) && job >= 1 ? (job - 1) * rounds : 0,
    job: run,
    args: (name) => [String(cases.indexOf(name))],
  });
  const [pairs, aa] = [fresh.pairs["regions"] ?? [], fresh.pairs["closures~aa"] ?? []];
  const reads = limitReads(pairs, aa, PARTS);
  const timesOf = (name: string): readonly [closures: number, regions: number] => {
    const own = pairs.filter((record) => record.case === name);
    return [median(own.map((record) => record.a)) * 1e6, median(own.map((record) => record.b)) * 1e6];
  };
  const lines = [
    `The regions of generated JavaScript against the closures (D316), ${String(rounds)} rounds, run ${run}.`,
    "",
    "| Hot part | Closures (ns) | Regions (ns) | Ratio | Limit | Outcome | Compilation, closures (ns) | Compilation, regions (ns) | Evaluations that repay |",
    "| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: |",
    ...reads.map((read) => {
      const [closures, regions] = timesOf(read.case);
      const [before, after] = timesOf(`${read.case}${COMPILE}`);
      const gain = closures - regions;
      const repay = gain > 0 ? String(Math.ceil((after - before) / gain)) : "never";
      return `| ${read.case} | ${closures.toFixed(1)} | ${regions.toFixed(1)} | ${read.ratio.toFixed(3)} | ${String(read.limit)} | ${read.outcome} | ${before.toFixed(0)} | ${after.toFixed(0)} | ${repay} |`;
    }),
  ];
  const text = `${lines.join("\n")}\n`;
  console.log(text);
  const summary = process.env["GITHUB_STEP_SUMMARY"];
  if (summary !== undefined && summary !== "") appendFileSync(summary, `${text}\n`);
  return closeGate(REGION_GATE, reads);
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  if (process.argv[2] === "child") {
    const [arm, index] = [process.argv[3], Number(process.argv[4])];
    const part = PARTS[Math.floor(index / 2)];
    if ((arm !== "closures" && arm !== "regions") || part === undefined) throw new Error("Give the arm closures or regions, and the index of a case.");
    const call = index % 2 === 0 ? evaluationOf(arm, part) : () => planOf(arm, part);
    const time = timeArm(call, { samples: SAMPLES, targetMs: TARGET_MS, warmMs: 100 });
    process.stdout.write(`${JSON.stringify({ ms: time.ms, hash: resultsOf(arm, part) })}\n`);
  } else if (!(await regionGate(REGION_ROUNDS, process.env["BENCH_RUN"] ?? "1"))) process.exitCode = 1;
}
