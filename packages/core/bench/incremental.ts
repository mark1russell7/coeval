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
import { gateLine, limitVerdict, timeArm, writeGateLine, type LimitOutcome, type PairedTime } from "@mark1russell7/rigor-bench";
import { freshRun } from "@mark1russell7/rigor-bench/fresh";
import { filters } from "../src/query-filters.test-support.ts";
import { evaluateQuery, startIncremental, type QueryDocument, type QueryResult, type QueryRow, type QueryTableData } from "../src/query.ts";
import { GATE_ROUNDS } from "./checkpoints.ts";
import { SAMPLES, TARGET_MS } from "./settings.ts";

/** One rung of the gate: the count of rows, and the limit of the ratio `plan / full`. */
export interface Rung {
  readonly name: string;
  readonly rows: number;
  readonly limit: number;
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

/** The read of one rung. */
export interface RungRead {
  readonly case: string;
  readonly outcome: LimitOutcome;
  readonly limit: number;
  /** The median ratio `plan / full`. */
  readonly ratio: number;
}

/** This function gives the outcome of each rung. Each rung has its own limit, and its A/A rounds give its noise. */
export function rungReads(candidate: readonly PairedTime[], aa: readonly PairedTime[], rungs: readonly Rung[] = RUNGS): RungRead[] {
  return rungs.map((rung) => {
    const own = (records: readonly PairedTime[]): PairedTime[] => records.filter((record) => record.case === rung.name);
    const verdict = limitVerdict(own(candidate), own(aa), { limit: rung.limit, aaFrom: "rounds" });
    return { case: rung.name, outcome: verdict.outcome, limit: rung.limit, ratio: verdict.cases[0]?.ratio ?? Number.NaN };
  });
}

/** This function runs the gate, and prints one line for each rung. The result is `true` when each rung is within its limit. */
export async function incrementalGate(rounds: number, run: string, flags: readonly string[] = []): Promise<boolean> {
  const file = fileURLToPath(import.meta.url);
  const arm = (id: ArmName) => ({ id, command: [process.execPath, ...flags, file, "child", id] });
  const job = Number(run);
  const fresh = await freshRun({
    base: arm("full"),
    candidates: [arm("plan")],
    cases: RUNGS.map((rung) => rung.name),
    rounds,
    roundOffset: Number.isInteger(job) && job >= 1 ? (job - 1) * rounds : 0,
    job: run,
    args: (name) => [String(RUNGS.findIndex((rung) => rung.name === name))],
  });
  const reads = rungReads(fresh.pairs["plan"] ?? [], fresh.pairs["full~aa"] ?? []);
  console.log(`One changed row in a kept query with a join against the full evaluation (K323, D370), ${String(rounds)} rounds:`);
  for (const read of reads) console.log(`  ${read.case}: ${read.outcome}, ratio ${read.ratio.toFixed(5)}, limit ${String(read.limit)}.`);
  const line = gateLine(reads, { title: "Incremental query gate", enforced: true });
  writeGateLine(line);
  return line === undefined;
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
