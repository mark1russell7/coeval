/*
 * The speed gate of a kept query with a join (K323, D370), at 1,000 and 100,000 rows.
 *
 *   node packages/core/bench/incremental.ts                              the gate
 *   node packages/core/bench/incremental.ts child <arm> <index of rung>  one arm of one rung, for the fresh runner
 *
 * The two arms change one row and give the same result. The arm `full` evaluates the query over all the rows. The arm
 * `plan` applies the change to the incremental plan. The claim of each rung is a limit of the ratio `plan / full`. The
 * two arms are in one run on one machine, thus the claim does not depend on the machine. The A/A pair (full, full)
 * gives the noise.
 *
 * `paths.ts` starts the gate after its table, in each job of the workflow `bench.yml`. A block or a no read fails the job.
 */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { timeArm } from "@mark1russell7/rigor-bench";
// These imports do not use `query.ts`. That entry also loads the text forms and SQLite, and the gate does not measure them.
import type { QueryDocument, QueryResult } from "../src/query-document.ts";
import { evaluateQuery, type QueryRow, type QueryTableData } from "../src/query-evaluate.ts";
import { filters } from "../src/query-filters.test-support.ts";
import { startIncremental } from "../src/query-incremental.ts";
import { GATE_ROUNDS, limitGate, type LimitRung } from "./limit-gate.ts";
import { SAMPLES, TARGET_MS } from "./settings.ts";

/** One rung of the gate: the count of rows, and the limit of the ratio `plan / full`. */
export interface Rung extends LimitRung {
  readonly rows: number;
}

/** The rungs. The time of a change does not grow with the rows, so the larger rung has the lower limit. */
export const RUNGS: readonly Rung[] = [
  { name: "1,000 rows", rows: 1000, limit: 0.25 },
  { name: "100,000 rows", rows: 100_000, limit: 0.01 },
];

export type ArmName = "full" | "plan";

/** The count of the rows of the joined table, and the count of the groups. */
const PEOPLE = 100;
const TEAMS = 20;
const LIMITS = { rows: 1_000_000 };

/** The query: the count and the sum of the orders of each team, with the largest sum first. */
const QUERY: QueryDocument = {
  format: "query/1",
  from: { table: "orders", as: "o" },
  joins: [{ table: "people", as: "p", kind: "left", on: [{ left: "o.who", right: "p._id" }] }],
  where: { "o.cost": { $gte: 1 } },
  group: { by: ["p.team"], totals: [{ as: "n", fn: "count" }, { as: "spent", fn: "sum", column: "o.cost" }] },
  order: [{ column: "spent", direction: "desc" }],
};

/** This function gives the text of a number with six digits, so the order of the ids is the order of the numbers. */
const digits = (n: number): string => String(n).padStart(6, "0");
const orderOf = (n: number, cost: number): QueryRow => ({ id: `o${digits(n)}`, values: { who: `p${digits((n + cost) % PEOPLE)}`, cost } });

/**
 * This function gives the change of one arm of a rung. The rows and the plan exist before the first call. Each call gives the
 * middle order a cost and a person, and the result has all the rows.
 */
export function changeOf(arm: ArmName, rung: Rung): (cost: number) => QueryResult {
  const orders = Array.from({ length: rung.rows }, (_, n) => orderOf(n, n % 7));
  const people = Array.from({ length: PEOPLE }, (_, n) => ({ id: `p${digits(n)}`, values: { team: `team ${digits(n % TEAMS)}` } }));
  const tables: ReadonlyMap<string, QueryTableData> = new Map<string, QueryTableData>([
    ["orders", { fields: [{ name: "who", type: "ref", table: "people" }, { name: "cost", type: "number" }], rows: orders }],
    ["people", { fields: [{ name: "team", type: "text" }], rows: people }],
  ]);
  const middle = rung.rows / 2;
  if (arm === "full") {
    return (cost) => {
      orders[middle] = orderOf(middle, cost);
      return evaluateQuery(QUERY, tables, filters, LIMITS);
    };
  }
  const start = startIncremental(QUERY, tables, filters, LIMITS);
  if (!start.ok) throw new Error(`The query has no plan: ${JSON.stringify(start)}.`);
  return (cost) => {
    const row = orderOf(middle, cost);
    return start.plan.apply(new Map([["orders", [{ id: row.id, row }]]]), LIMITS);
  };
}

/** This function runs the gate. The result is `true` when each rung is within its limit. */
export function incrementalGate(rounds: number, run: string, flags: readonly string[] = []): Promise<boolean> {
  const intro = "One changed row in a kept query with a join against the full evaluation (K323, D370)";
  return limitGate({ file: import.meta.url, base: "full", candidate: "plan", rungs: RUNGS, id: "incremental-query", title: "Incremental query gate", intro }, rounds, run, flags);
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  if (process.argv[2] === "child") {
    const [arm, rung] = [process.argv[3], RUNGS[Number(process.argv[4])]];
    if ((arm !== "full" && arm !== "plan") || rung === undefined) throw new Error("Give the arm full or plan, and the index of a rung.");
    const change = changeOf(arm, rung);
    let calls = 0;
    const time = timeArm(() => change((calls += 1) % 5), { samples: SAMPLES, targetMs: TARGET_MS, warmMs: 100 });
    process.stdout.write(`${JSON.stringify({ ms: time.ms, hash: JSON.stringify(change(9)) })}\n`);
  } else if (!(await incrementalGate(GATE_ROUNDS, process.env["BENCH_RUN"] ?? "1"))) process.exitCode = 1;
}
