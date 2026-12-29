/*
 * The speed gate of a plan that tunes itself (K16, D310): a tuned plan of `prepareTuned` against the plan of `prepare`.
 *
 *   node packages/core/bench/tune.ts                              the gate
 *   node packages/core/bench/tune.ts child <arm> <index of rung>  one arm of one rung, for the fresh runner
 *
 * The two arms give the same column. The first rung is the gain: a part of the formula reads two settings that do not
 * change. The second rung is the cost: no name has one value, thus the tuned plan has only one more call. The third rung is
 * the gain of generated code for the hot branch that the counts select (TUNE.REGION, D380). The limit of each rung is a
 * ratio `tuned / plain`. Each rung also has the highest ratio of the CI jobs in `tune-runs.json`, and the gate calculates the
 * rounds of a noisy job from it (D407).
 *
 * The two arms have the same history: each process first runs a counting plan until it changes. V8 keeps the call targets of a
 * piece of code for all plans of a process. Thus a process with one formula only is faster than a process with two, also
 * without this entry (D310). Without the same history, the gate reads that difference and not the cost of the call.
 *
 * The timed work of the rung of generated code keeps no result (D408). `--predictable-gc-schedule` gives V8 a small young heap.
 * When a collection comes in the middle of a kept column, V8 finds each result object alive. It then makes the objects of that
 * literal in the old heap, and it does not go back. The rung then read 0.33 to 0.38 in place of 0.22, for the same code.
 *
 * `TUNE_SLOW` gives a factor on the time of the tuned arm. A read with 1.5 shows that a loss of that size turns the gate red.
 */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Context, context, formulaMachine, jsRegions, prepare, type Result } from "../src/index.ts";
import { prepareTuned, type TunedPlan } from "../src/tune.ts";
import { GATE_ROUNDS, limitGate, type LimitRung, measureArm } from "./limit-gate.ts";

/** One rung of the gate: the formula, the names of a row and the limit of its ratio. */
export interface TuneRung extends LimitRung {
  readonly doc: unknown;
  readonly names: (row: number) => Readonly<Record<string, unknown>>;
  /** `true` when the tuned plan gives its hot parts to `jsRegions`. */
  readonly generated?: boolean;
}

const ref = (...path: string[]): unknown => ({ type: "ref", value: path });
const op = (name: string, ...args: unknown[]): unknown => ({ type: ["ops", name], value: args });

const PRICE = op("add", ref("self", "price"), op("mul", op("mul", ref("names", "rate"), ref("names", "tax")), op("add", ref("names", "rate"), 1)));

/** A hot branch, and a cold branch that no row takes. */
const HOT_BRANCH = {
  type: "if",
  value: {
    test: ref("names", "member"),
    then: op("add", op("mul", ref("names", "price"), ref("names", "count")), op("mul", ref("names", "price"), 2)),
    else: op("mul", op("mul", ref("names", "price"), ref("names", "price")), op("mul", ref("names", "count"), ref("names", "count"))),
  },
};

/** The rungs: a formula with two settings that do not change, the same formula with settings that change, and a hot branch. */
export const FORMULAS: readonly TuneRung[] = [
  { name: "a formula with two settings that do not change", limit: 0.7, highest: 0.467, doc: PRICE, names: () => ({ rate: 2, tax: 3 }) },
  { name: "a formula with settings that change", limit: 1.1, highest: 1.058, doc: PRICE, names: (row) => ({ rate: row, tax: row + 1 }) },
  // The highest ratio of the 83 jobs before the step of D408 is 0.239, and the lowest ratio of the 11 jobs after it is 0.318.
  { name: "a hot branch in generated code", limit: 0.27, highest: 0.24, doc: HOT_BRANCH, names: (row) => ({ member: true, price: row, count: row + 1 }), generated: true },
];

/** The count of the rows of a column, and the count of the evaluations with counters. */
const ROWS = 1000;
const AFTER = 100;

export type TuneArm = "plain" | "tuned";

const machine = formulaMachine({ ops: { add: (a: number, b: number) => a + b, mul: (a: number, b: number) => a * b }, pure: true });

/** This function gives the contexts of the rows of a rung. */
const contextsOf = (rung: TuneRung): readonly Context[] => Array.from({ length: ROWS }, (_, row) => context({ self: { price: row }, names: rung.names(row) }));

/** This function gives a plan of a rung that already changed to its faster plan. */
export function tunedOf(rung: TuneRung): TunedPlan {
  const plan = prepareTuned(machine, rung.doc, { after: AFTER, ...(rung.generated === true ? { regions: jsRegions } : {}) });
  for (const each of contextsOf(rung).slice(0, AFTER + 1)) plan.evaluate(each);
  return plan;
}

/** The work of one arm of a rung. */
export interface ArmWork {
  /** The work that the gate times. */
  readonly timed: () => unknown;
  /** The column that the two arms compare. */
  readonly column: () => readonly Result[];
}

/**
 * This function gives the work of one arm of a rung. The plan and the contexts exist before the first call. The timed work of
 * generated code adds the values of the rows, thus each result object is dead before the next row (D408).
 */
export function workOf(arm: TuneArm, rung: TuneRung): ArmWork {
  const tuned = tunedOf(rung);
  const plan = arm === "tuned" ? tuned : prepare(machine, rung.doc);
  const contexts = contextsOf(rung);
  const column = (): readonly Result[] => contexts.map((each) => plan.evaluate(each));
  const sum = (): number => {
    let total = 0;
    for (const each of contexts) {
      const result = plan.evaluate(each);
      if (result.ok) total += result.value as number;
    }
    return total;
  };
  return { timed: rung.generated === true ? sum : column, column };
}

/** This function runs the gate. The result is `true` when each rung is within its limit. */
export function tuneGate(rounds: number, run: string, flags: readonly string[] = []): Promise<boolean> {
  const intro = `A plan that tuned itself against the plan of prepare, on ${String(ROWS)} rows (K16, D310)`;
  return limitGate({ file: import.meta.url, base: "plain", candidate: "tuned", rungs: FORMULAS, id: "tune", title: "Tune gate", intro }, rounds, run, flags);
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  if (process.argv[2] === "child") {
    const [arm, rung] = [process.argv[3], FORMULAS[Number(process.argv[4])]];
    if ((arm !== "plain" && arm !== "tuned") || rung === undefined) throw new Error("Give the arm plain or tuned, and the index of a rung.");
    const { timed, column } = workOf(arm, rung);
    measureArm(timed, column, arm === "tuned" ? Number(process.env["TUNE_SLOW"] || "1") : 1);
  } else if (!(await tuneGate(GATE_ROUNDS, process.env["BENCH_RUN"] ?? "1"))) process.exitCode = 1;
}
