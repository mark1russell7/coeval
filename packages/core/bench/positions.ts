/*
 * The speed gate of one plan at many positions (K17, D309): `plan.evaluateEach` against one `plan.evaluate` for each
 * position of a sheet column.
 *
 *   node packages/core/bench/positions.ts                              the gate
 *   node packages/core/bench/positions.ts child <arm> <index of rung>  one arm of one rung, for the fresh runner
 *
 * The two arms give the same column. The arm `one` makes a context for each row, as a host without a list does. The arm
 * `each` gives the rows to the plan. The gain is the cost of a context and of a runtime for each row, thus it is large
 * for a short formula and small for a long one. The limit of each rung is a ratio `each / one`.
 */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { context, formulaMachine, prepare, type Result } from "../src/index.ts";
import { GATE_ROUNDS, limitGate, type LimitRung, measureArm } from "./limit-gate.ts";

/** One rung of the gate: the formula of a column, and the limit of its ratio. */
export interface ColumnRung extends LimitRung {
  readonly doc: unknown;
}

const ref = (...path: string[]): unknown => ({ type: "ref", value: path });
const op = (name: string, ...args: unknown[]): unknown => ({ type: ["ops", name], value: args });

/** The rungs: a column of one read, and a column of two operations with a name of the sheet. */
export const COLUMNS: readonly ColumnRung[] = [
  { name: "a column of one read", limit: 0.85, doc: ref("self", "price") },
  { name: "a column of two operations", limit: 0.97, doc: op("add", ref("self", "price"), op("mul", ref("self", "count"), ref("names", "tax"))) },
];

/** The count of the rows of a column. */
const ROWS = 1000;

export type ColumnArm = "one" | "each";

const machine = formulaMachine({ ops: { add: (a: number, b: number) => a + b, mul: (a: number, b: number) => a * b } });
const rows = Array.from({ length: ROWS }, (_, row) => ({ price: row, count: row + 1 }));

/** This function gives the evaluation of the column of one arm of a rung. The plan and the rows exist before the first call. */
export function columnOf(arm: ColumnArm, rung: ColumnRung): () => readonly Result[] {
  const plan = prepare(machine, rung.doc);
  const sheet = context({ names: { tax: 2 } });
  return arm === "each" ? () => plan.evaluateEach(rows, sheet) : () => rows.map((self) => plan.evaluate({ ...sheet, self }));
}

/** This function runs the gate. The result is `true` when each rung is within its limit. */
export function positionsGate(rounds: number, run: string, flags: readonly string[] = []): Promise<boolean> {
  const intro = `One plan at ${String(ROWS)} positions with evaluateEach against one evaluate for each position (K17, D309)`;
  return limitGate({ file: import.meta.url, base: "one", candidate: "each", rungs: COLUMNS, id: "positions", title: "Positions gate", intro }, rounds, run, flags);
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  if (process.argv[2] === "child") {
    const [arm, rung] = [process.argv[3], COLUMNS[Number(process.argv[4])]];
    if ((arm !== "one" && arm !== "each") || rung === undefined) throw new Error("Give the arm one or each, and the index of a rung.");
    measureArm(columnOf(arm, rung));
  } else if (!(await positionsGate(GATE_ROUNDS, process.env["BENCH_RUN"] ?? "1"))) process.exitCode = 1;
}
