/*
 * The slope of the walks of STATIC.LINEAR on a log-log ladder (K208, D97).
 *
 *   pnpm exec tsx packages/core/bench/ladder.ts [<levels of the first rung> [<rounds>]]
 *   node packages/core/bench/ladder.ts merge <run 1 JSON> <run 2 JSON> ...
 *
 * STATIC.LINEAR says that a walk takes time linear in the size of the document. One ratio of two sizes cannot tell a
 * constant factor from a power. Thus this script measures each walk at four sizes: N, 2N, 4N and 8N levels of
 * `op("add", doc, 1)`. In each round, it fits the slope of log t against log n by least squares. A linear walk gives
 * a slope of 1, and a walk of the square of the size gives 2.
 *
 * Two more walks read the names of the scope rules (K257, D201). The type check reads a sequence of N / 4 to 2N named
 * steps, where each step reads the name of the step before it. It also reads a nest of N / 4 to 2N binders: `let`, and
 * at each tenth level a function that a call applies. Each level binds `x` again. Before K257, both documents gave
 * each part a copy of its names, thus a time and a memory of the square of the size. A step of the type check costs
 * more than a level of the chain, thus these walks take a quarter of the levels, as the walks of `check` do (D209).
 *
 * Two more walks read values that share their parts (K259, D207). Each level of such a value holds the level below it
 * in two fields. `docEquals` compares two such values that are not one object, and `encodeValue` writes such a value
 * with `NaN` at its leaf. Before K259, `encodeValue` read each way to the leaf, thus a time of 2^n for n levels.
 *
 * Four walks read a wide document of n parts at one level (K267, D278): `prepare` of a function with n parameters, of an
 * operator with n terms and of a `let` with n bindings, and `check` of a panel with n children. A parameter costs less than
 * a term or a binding, thus the function has 3 n parameters, and each pass calls it three times as often (D402). With n
 * parameters, the constant part of `prepare` had the cost of 83 parameters, and the linear walk read a slope of 0.86 to
 * 0.89. With 8 n parameters, each hash table of the names grew from 40 KB to 320 KB along the rungs. The larger tables do
 * not fit the fast caches of each CPU, thus the walk read 1.00 on one model and 1.08 on another (D386). With 2 n parameters, the constant part
 * showed again: one model read 0.955 to 0.979, and the band ends at 0.948. A child and a binding cost more than a level of
 * the chain, thus the panel has n / 4 children and the `let` has n / 4 bindings (D209). With n of them, these two walks took
 * a third of the ladder, and the job of the plain gate passed its limit of 15 minutes on a slow runner.
 *
 * All rungs run in one process, in turns. Each round has some passes, and each pass measures each arm one time, in an
 * order that a seed draws for that pass (D383). Before, the order turned by one place in each pass and went back to
 * front in each second round. Each arm then had the same two neighbors in each pass, and the time of an arm
 * depends on the arms around it. Thus the two documents of the A/A arm did not read the same time, on a quiet machine too.
 * The time of a rung in a round is the median of its passes. Each sample walks 8N levels: 8 calls at N, 4 at 2N, 2 at 4N and 1 at 8N.
 * The wide function makes three times these calls, thus each of its samples reads 72 N parameters (D402).
 *
 * The A/A arm is a second document of 4N levels, made in the same way, and measured in the same passes. Its ratio to
 * the first document of 4N levels is the noise of one rung. It must be near 1. One full collection by `gc()` follows
 * the documents and goes before the first round (D215). It moves each document to the old generation in the order of
 * its addresses. Without it, all documents are in the young generation at the first round, and the scavenges of the
 * first rounds copy them. In the Measure run 43628377137, the A/A band of `refsOf` was then 0.923 to 0.977.
 *
 * One full collection by `gc()` also goes before each timed pass (K302). Thus each pass starts with the same heap, and
 * each collection in a pass comes from the arm of that pass. Without it, a pass got the collections of the garbage of
 * the arm before it. In the flip row of slope 2 of the Measure run 43641276978, the A/A ratio of `refsOf` was 0.909, and
 * 1.003 without the time of the collections. One pass of a linear walk allocates approximately the same bytes at each
 * rung, 12 to 34 MB, and a semi-space has 64 MB. The trace of the flip gives the collections in each pass.
 *
 * STATIC.LINEAR also says that a walk takes memory linear in the size of the document (K209, D105). After all timed
 * rounds, a second phase measures the bytes that one call allocates, in calls of their own. Thus the timed passes keep
 * the conditions of D97. The only flags of V8 at the start set the size of the young generation (D215). Each measured
 * call starts after a full collection by `gc()`. The bytes are the change of `heapUsed` across the call, plus the bytes
 * that each collection in the call frees. A `GCProfiler` gives those collections. Thus a scavenge in the call loses no
 * bytes. The script subtracts the bytes of an empty measure. The memory phase uses the same rungs, the same orders, the same A/A arm and the same rounds.
 * Each round fits the slope of log bytes against log n. The memory verdict is only an upper bound. A slope well under 1
 * shows a large fixed part of the bytes of a call, and that slope also passes.
 *
 * The script prints two tables and one line `MEASURE {json}`. With `LADDER_JSON`, it also writes the slopes of each
 * round to that file. `LADDER_RUN` names the run. The mode `merge` reads the files of some runs, pools their slopes
 * and gives the verdict. Node removes the types of this script. The verdict job installs the packages, because the
 * script imports `@mark1russell7/rigor-statistics` (D114). The workflow `measure.yml` runs the ladder in CI, because
 * a shared machine gives unreliable numbers.
 *
 * The time verdict reads a band around 1, because the collector of the heap adds a small slope on a real machine (D205).
 * Each verdict reads the distribution-free 90 % interval of the median slope, not the spread of single rounds (D215).
 * The process runs with a young generation of a fixed size, because V8 sizes it from the rate of all walks. Thus the
 * time of one walk does not change with the other walks of the process (D215). The script starts itself again with
 * the flags of that size when its process does not have them.
 *
 * The mode `merge` prints the gate of the verdicts as report only (K227, D164). With `LADDER_BLOCK=1`, a block gives the
 * exit code 3. It also prints the smallest slope that gives a block with the spread of its own runs. Under that size, it
 * has no read. With `LADDER_INJECT=s`, each call walks more levels, so the levels of one call grow as `n^s`. The count of
 * calls does not change, so the fault of a flip keeps the setting of the plain gate.
 *
 * The mode `merge` also prints the margin of each walk to the nearest edge of its verdict, in spreads of its runs (D343).
 * With `LADDER_BLOCK=1`, a walk that passes with a margin under 1 spread gives the exit code 4. Thus a gate that passes
 * or blocks by chance shows before it blocks. One counted run has no spread, so it has no such read. The spread is at least
 * the noise that the A/A pairs of the same runs give (D402).
 *
 * With `LADDER_TRACE=1`, the script records each collection of V8 that starts in a timed pass (K302). The observer of
 * Node gives the collections after the rounds, and the start of each collection puts it in one pass. The run file then
 * has the time, the collections and their milliseconds of each pass, and the summary has one more table. It shows the
 * A/A ratio of the time, and of the time without the collections.
 *
 * The statistics come from `@mark1russell7/rigor-statistics`: the median and its interval, the quantiles, the least
 * squares fit, the mean, the standard deviation and the t quantile (D114, D215). The verdicts stay here, because the
 * shared packages do not have them. A comment names the issue of each gap.
 */
import { random } from "@mark1russell7/rigor-generators";
import { leastSquares, mean, meanInterval, median, medianInterval, quantile } from "@mark1russell7/rigor-statistics";
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { constants as perfConstants, PerformanceObserver, type PerformanceEntry } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { getHeapSpaceStatistics } from "node:v8";
import { type Margin, LEAST_SPREADS, isThin, marginOf, marginText } from "./margin.ts";
import { allocated, exposedGc } from "./memory.ts";

type Kernel = typeof import("../src/index.ts");

/** The measures of one walk in one run. */
interface WalkRun {
  readonly name: string;
  /** The median time of one call at each rung, across the rounds, in nanoseconds. */
  readonly ns: readonly number[];
  /** The slope of each round. */
  readonly slopes: readonly number[];
  /** The A/A ratio of each round: the second document of 4N levels against the first. */
  readonly aa: readonly number[];
  /** The visits or the references of one call at each rung. They show the work of one call. */
  readonly counts: readonly number[];
  /** The median bytes that one call allocates at each rung, across the rounds. */
  readonly bytes: readonly number[];
  /** The slope of log bytes against log n in each round. */
  readonly byteSlopes: readonly number[];
  /** The A/A ratio of the bytes in each round: the second document of 4N levels against the first. */
  readonly byteAa: readonly number[];
}

/** The measures of one run. */
interface LadderRun {
  readonly run: string;
  /** The id and the attempt of the CI run, when a CI run made it. */
  readonly ci?: string | undefined;
  readonly cpu: string;
  readonly node: string;
  readonly levels: readonly number[];
  readonly rounds: number;
  readonly passes: number;
  readonly seconds: number;
  /** The seconds of the memory phase. `seconds` includes them. */
  readonly memorySeconds: number;
  /** The size of the young generation of the process, in MB, from the new space of V8 (D215). Runs before D215 have none. */
  readonly young?: number;
  /** The median bytes of an empty measure, across the rounds. The bytes of each walk do not include them. */
  readonly baseBytes: number;
  readonly walks: readonly WalkRun[];
  /** The collections of V8 in the timed passes, with `LADDER_TRACE=1` (K302). */
  readonly trace?: Trace;
}

/**
 * The record of one arm with `LADDER_TRACE=1` (K302). Each list has one entry for each counted round, and each entry has
 * one value for each pass, in the order of the passes.
 */
interface TraceArm {
  readonly walk: string;
  readonly step: number;
  /** True for the second document of the A/A rung. */
  readonly second: boolean;
  /** The calls of one pass. */
  readonly calls: number;
  /** The time of one call in each pass, in nanoseconds. */
  readonly ns: readonly (readonly number[])[];
  /** The scavenges that start in each pass. */
  readonly minor: readonly (readonly number[])[];
  /** The other collections that start in each pass. */
  readonly other: readonly (readonly number[])[];
  /** The milliseconds of the collections that start in each pass. */
  readonly gcMs: readonly (readonly number[])[];
}

/** The collections of V8 in the timed rounds of one run (K302). */
interface Trace {
  readonly arms: readonly TraceArm[];
  /** The collections that start between two timed passes, from the start of the first pass to the end of the last pass. */
  readonly between: { readonly count: number; readonly ms: number };
}

/** The passes of the timed rounds and the collections of V8, as the trace records them (K302). */
interface TraceLog {
  /** `windows[2 b]` and `windows[2 b + 1]`: the start and the end of pass `b`, from `performance.now()`. */
  readonly windows: Float64Array;
  /** The arm of each pass. */
  readonly owners: Int32Array;
  /** The time of one call in each pass, in nanoseconds. */
  readonly ns: Float64Array;
  /** The count of the recorded passes. */
  size: number;
  readonly entries: PerformanceEntry[];
  readonly observer: PerformanceObserver;
}

/** The levels of the first rung, when the command line gives none. */
export const BASE = 250;
/** The parameters of the wide function for each level of a rung (D386, D402): 750 at the first rung and 6000 at the last. */
export const FN_WIDTH = 3;
/** The calls of the wide function for each call of another walk. Each pass then reads 72 N parameters. */
export const FN_CALLS = 3;
/** The steps of the rungs, as multiples of N. */
export const STEPS = [1, 2, 4, 8] as const;
/** The rung with a second document: the A/A arm. */
const AA_STEP = 4;
/** The passes of one round. The time of a rung in the round is the median of its passes. */
const PASSES = 5;
/** The rounds before the measures. Their times do not count. They give the compiler the same code for each rung. */
const WARM_ROUNDS = 2;
/** The claim is linear when the interval meets the band of `BAND` and its upper end is less than this value. */
const UPPER = 1.2;
/**
 * The time verdict reads the band from `1 - BAND` to `1 + BAND`, not the point 1 (D205). On a CI runner, a walk with a
 * linear count of steps reads a time slope of up to 1.027, because the collector of the heap does more work in a larger
 * heap. The value is the worst slope of 10 counted runs minus 1, plus the spread of those runs, for the walk with the
 * largest sum. The runs are the 5 jobs `ladder` and the 5 linear jobs of `ladder-plain` of the Measure run 43350977054.
 */
const BAND = 0.052;
/** The level of each interval of a slope: the distribution-free interval of the median of the rounds (D215). */
const LEVEL = 0.9;
/**
 * The size of each semi-space of the young generation of V8, in MB (D215). The largest arm of the walks allocates
 * approximately 33 MB in one call. With a larger semi-space, no object of one call lives through two scavenges, thus
 * no arm moves its garbage to the old generation. With the default, V8 grows the semi-space from 1 MB by the rate of
 * all arms, and the same document of 500 steps took 9.4 ms in one process and 11.0 ms in another.
 */
const SEMI_SPACE_MB = 64;
/** The flags of V8 that fix the size of the young generation. */
const YOUNG_FLAGS = [`--min-semi-space-size=${SEMI_SPACE_MB}`, `--max-semi-space-size=${SEMI_SPACE_MB}`] as const;

/** This function gives the slope of the least squares line of log y against log x: `leastSquares` of rigor-statistics. */
function slope(xs: readonly number[], ys: readonly number[]): number {
  return leastSquares(xs.map((x) => [Math.log(x)]), ys.map(Math.log)).coefficients[1] as number;
}

/**
 * This function gives the mean and the half width of its 90 % interval: `meanInterval` of rigor-statistics.
 * One value has no interval, so its half width is NaN.
 */
function runsInterval(values: readonly number[]): { readonly mean: number; readonly half: number } {
  if (values.length < 2) return { mean: mean(values), half: Number.NaN };
  return meanInterval(values, 0.9);
}

function fixed(value: number, digits = 3): number {
  return Number(value.toFixed(digits));
}

/*
 * `verdict`, `memoryVerdict` and `counts` stay here, although rigor-bench has `slopeVerdict` (mark1russell7/rigor#35).
 * That function reads the rungs of each round, and a run file of the ladder keeps only the slopes. It also has a third
 * outcome, `cannot decide`. The gate and the margins of this script read two outcomes (D164, D343).
 */

/** This function gives the verdict of an interval: linear when it meets the band of `BAND` and its upper end is under `UPPER`. */
function verdict(low: number, high: number): string {
  return low <= 1 + BAND && high >= 1 - BAND && high < UPPER ? "linear" : "not linear";
}

/**
 * This function gives the memory verdict of an interval: at most linear when its upper end is at most `UPPER`. It is
 * only an upper bound, thus a low end under 1 also passes (D105).
 */
function memoryVerdict(_low: number, high: number): string {
  return high <= UPPER ? "at most linear" : "over the bound";
}

/**
 * The summary of the slopes of one walk: the median, and the distribution-free 90 % interval of that median (D215). The
 * verdict reads that interval. The 5th and the 95th percentile of the rounds show the spread of one round. Before
 * D215, the verdict read them, so one slow round blocked a linear walk. The A/A ratio keeps its percentiles.
 */
function summarize(walk: { readonly slopes: readonly number[]; readonly aa: readonly number[] }, judge = verdict) {
  const { low, high } = medianInterval(walk.slopes, LEVEL);
  return {
    slope: fixed(median(walk.slopes)),
    low: fixed(low),
    high: fixed(high),
    p05: fixed(quantile(walk.slopes, 0.05)),
    p95: fixed(quantile(walk.slopes, 0.95)),
    aa: fixed(median(walk.aa)),
    aaP05: fixed(quantile(walk.aa, 0.05)),
    aaP95: fixed(quantile(walk.aa, 0.95)),
    verdict: judge(low, high),
  };
}

/** The summary of the memory slopes of one walk, with the memory verdict (D105). */
function memorySummary(walk: { readonly byteSlopes: readonly number[]; readonly byteAa: readonly number[] }) {
  return summarize({ slopes: walk.byteSlopes, aa: walk.byteAa }, memoryVerdict);
}

/**
 * This function gives the order of the arms in one pass: a permutation from a seed (D383). The seed holds the name of
 * the run, thus a run that replaces another run has other orders, and the same run always has the same orders.
 *
 * @param run - The name of the run, from `LADDER_RUN`.
 * @param round - The index of the round, with the warm rounds.
 * @param pass - The index of the pass in its round.
 * @param length - The count of the arms.
 * @returns The index of each arm, one time each.
 */
export function orderOf(run: string, round: number, pass: number, length: number): number[] {
  return random(`ladder ${run} ${round} ${pass}`).shuffle(Array.from({ length }, (_, index) => index));
}

function writeSummary(lines: readonly string[]): void {
  const text = `${lines.join("\n")}\n`;
  process.stdout.write(text);
  const file = process.env["GITHUB_STEP_SUMMARY"];
  if (file !== undefined && file !== "") appendFileSync(file, `${text}\n`);
}

/** This function gives a document of `levels` nested additions around one reference. */
function chain(levels: number): unknown {
  let doc: unknown = { type: "ref", value: ["names", "x"] };
  for (let index = 0; index < levels; index += 1) doc = { type: ["ops", "add"], value: [doc, 1] };
  return doc;
}

/** This function gives a sequence of `levels` named steps of the standard world. Each step reads the step before it (K257). */
function sequence(levels: number): unknown {
  const value: unknown[] = [];
  for (let index = 0; index < levels; index += 1) value.push({ type: "add", value: [index === 0 ? 1 : { type: "ref", value: ["names", `s${index - 1}`] }, 1], name: `s${index}` });
  return { type: "seq", value };
}

/**
 * This function gives a nest of `levels` binders of the formula kit (K257). Each level binds `x` again, and it binds
 * `v<level>` to the `x` around it. Each tenth level is a function that a call applies, and the other levels are `let`.
 */
function binders(levels: number): unknown {
  let body: unknown = { type: "list", value: [{ type: "ref", value: ["names", "x"] }, { type: "ref", value: ["names", "v0"] }] };
  for (let level = levels - 1; level >= 0; level -= 1) {
    const outer = level === 0 ? 0 : { type: "ref", value: ["names", "x"] };
    body =
      level % 10 === 9
        ? { type: "call", value: { fn: { type: "fn", value: { params: ["x", `v${level}`], body } }, args: [level, outer] } }
        : { type: "let", value: { bind: { x: level, [`v${level}`]: outer }, body } };
  }
  return body;
}

/** This function gives a value of `levels` records. Each record holds the record below it in the fields `a` and `b` (K259). */
function sharedValue(levels: number, leaf: unknown): unknown {
  let value = leaf;
  for (let index = 0; index < levels; index += 1) value = { a: value, b: value };
  return value;
}

/** This function gives the names `p0`, `p1` and so on, for a wide document (K267). */
function wideNames(width: number): string[] {
  return Array.from({ length: width }, (_, index) => `p${index}`);
}

/**
 * This function gives a document with `width` parts at one level (K267, PLAN.WIDE): a function with that count of
 * parameters, an operator with that count of terms, or a `let` with that count of bindings.
 */
function wide(form: "fn" | "operator" | "let", width: number): unknown {
  const refs = wideNames(width).map((name) => ({ type: "ref", value: ["names", name] }));
  if (form === "fn") return { type: "fn", value: { params: wideNames(width), body: refs[0] } };
  if (form === "operator") return { type: "fn", value: { params: ["x"], body: { type: ["ops", "add"], value: refs } } };
  return { type: "let", value: { bind: Object.fromEntries(wideNames(width).map((name) => [name, 1])), body: { type: "list", value: refs } } };
}

/** This function gives a panel with `width` boxes in one list of children (K267, D204). */
function siblings(width: number): unknown {
  const boxes = Array.from({ length: width }, () => ({ type: "box", value: { width: 1 } }));
  return { type: "panel", value: { children: { type: "list", value: boxes } } };
}

/**
 * This function gives a deep tree of the standard machine: `levels` panels, each in the list `children` of the panel
 * above it (K255, TREE.GRAPH-DEPTH). With `ref`, the root reads the JSON of its first child, thus each panel under it.
 */
function panels(levels: number, ref: boolean): unknown {
  let value: Record<string, unknown> = { width: 1 };
  for (let index = 1; index < levels; index += 1) value = { children: { type: "list", value: [{ type: "panel", value }] } };
  return { type: "panel", value: ref ? { ...value, width: { type: "ref", value: ["self", "children", 0] } } : value };
}

/**
 * This function gives a panel with one inner panel of `size` boxes, then `size` boxes whose width is a reference to the
 * inner panel. Each reference reads the JSON of one large node (K256, TREE.GRAPH-JSON).
 */
function shared(size: number): unknown {
  const boxes = Array.from({ length: size }, () => ({ type: "box", value: { width: 1 } }));
  const ref = { type: "ref", value: ["self", "parent", "children", 0] };
  const readers = Array.from({ length: size }, () => ({ type: "box", value: { width: ref } }));
  return { type: "panel", value: { children: { type: "list", value: [{ type: "panel", value: { children: { type: "list", value: boxes } } }, ...readers] } } };
}

/**
 * This function gives the fault of a flip test: a call that walks its document `times` more times, then a shorter document.
 * No document is deeper than its rung, so the fault does not reach the limit of the stack (K227, D164).
 */
function faulted(call: (doc: unknown) => number, times: number, rest: unknown): (doc: unknown) => number {
  return (doc) => {
    let total = call(doc);
    for (let time = 0; time < times; time += 1) total += call(doc);
    return rest === undefined ? total : total + call(rest);
  };
}

/** This function gives the smallest true slope that the time verdict blocks: the interval leaves the band or passes `UPPER`. */
function seenTime(low: number, high: number): number {
  const half = (high - low) / 2;
  return fixed(Math.min(1 + BAND + half, UPPER - half));
}

/** This function gives the smallest true slope that the memory verdict blocks: the upper end passes `UPPER`. */
function seenMemory(low: number, high: number): number {
  return fixed(UPPER - (high - low) / 2);
}

/** This function gives the true slope of the fault from `LADDER_INJECT`, or nothing with no fault (K227, D164). */
function injectedSlope(): number | undefined {
  const text = process.env["LADDER_INJECT"];
  if (text === undefined || text === "") return undefined;
  const slope = Number(text);
  if (!(slope >= 1)) throw new Error("Give a slope of at least 1 in LADDER_INJECT.");
  return slope;
}

/** This function starts the record of the collections of V8 for `passes` timed passes (K302). */
function startTrace(passes: number): TraceLog {
  const entries: PerformanceEntry[] = [];
  const observer = new PerformanceObserver((list) => {
    entries.push(...list.getEntries());
  });
  observer.observe({ entryTypes: ["gc"] });
  return { windows: new Float64Array(passes * 2), owners: new Int32Array(passes), ns: new Float64Array(passes), size: 0, entries, observer };
}

/** This function records one timed pass. It reads the end of the pass from `performance.now()`. */
function recordPass(log: TraceLog, opened: number, owner: number, ns: number): void {
  const end = performance.now();
  log.windows[log.size * 2] = opened;
  log.windows[log.size * 2 + 1] = end;
  log.owners[log.size] = owner;
  log.ns[log.size] = ns;
  log.size += 1;
}

/**
 * This function stops the record. Node gives each collection to the observer in a later turn of the event loop, and
 * the rounds do not give a turn. Thus it waits for some turns, then it takes the records that the observer still holds.
 */
async function stopTrace(log: TraceLog): Promise<void> {
  for (let turn = 0; turn < 3; turn += 1) await new Promise((resolve) => setImmediate(resolve));
  log.entries.push(...log.observer.takeRecords());
  log.observer.disconnect();
}

/** This function gives the pass that holds the time `at`, or -1 when no pass holds it. */
function passAt(log: TraceLog, at: number): number {
  let low = 0;
  let high = log.size - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if ((log.windows[middle * 2] as number) <= at) {
      found = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  return found !== -1 && at < (log.windows[found * 2 + 1] as number) ? found : -1;
}

/** This function puts each collection in its pass, and gives the record of the counted rounds (K302). */
function traceOf(
  log: TraceLog,
  arms: readonly { readonly w: number; readonly d: number; readonly calls: number }[],
  names: readonly string[],
  steps: readonly number[],
  rounds: number,
): Trace {
  const grid = (): number[][][] => arms.map(() => Array.from({ length: rounds }, () => new Array<number>(PASSES).fill(0)));
  const [ns, minor, other, gcMs] = [grid(), grid(), grid(), grid()];
  const place = (pass: number): { readonly round: number; readonly at: number; readonly owner: number } => ({
    round: Math.floor(pass / (PASSES * arms.length)) - WARM_ROUNDS,
    at: Math.floor(pass / arms.length) % PASSES,
    owner: log.owners[pass] as number,
  });
  const add = (target: number[][][], owner: number, round: number, at: number, value: number): void => {
    const row = (target[owner] as number[][])[round] as number[];
    row[at] = (row[at] as number) + value;
  };
  for (let pass = 0; pass < log.size; pass += 1) {
    const { round, at, owner } = place(pass);
    if (round >= 0) add(ns, owner, round, at, fixed(log.ns[pass] as number, 0));
  }
  const first = log.size === 0 ? 0 : (log.windows[0] as number);
  const last = log.size === 0 ? 0 : (log.windows[log.size * 2 - 1] as number);
  let count = 0;
  let ms = 0;
  for (const entry of log.entries) {
    if (entry.startTime < first || entry.startTime >= last) continue;
    const pass = passAt(log, entry.startTime);
    if (pass === -1) {
      count += 1;
      ms += entry.duration;
      continue;
    }
    const { round, at, owner } = place(pass);
    if (round < 0) continue;
    // The types of Node give no field detail to a PerformanceEntry, but Node gives the kind of a collection there.
    const kind = (entry as unknown as { readonly detail?: { readonly kind?: number } | null }).detail?.kind;
    add(kind === perfConstants.NODE_PERFORMANCE_GC_MINOR ? minor : other, owner, round, at, 1);
    add(gcMs, owner, round, at, entry.duration);
  }
  const lastDoc = steps.length - 1;
  return {
    arms: arms.map((arm, index) => ({
      walk: names[arm.w] as string,
      step: steps[arm.d] as number,
      second: arm.d === lastDoc,
      calls: arm.calls,
      ns: ns[index] as number[][],
      minor: minor[index] as number[][],
      other: other[index] as number[][],
      gcMs: (gcMs[index] as number[][]).map((row) => row.map((value) => fixed(value))),
    })),
    between: { count, ms: fixed(ms) },
  };
}

/**
 * This function gives the table of the trace (K302): for each walk, the collections in the passes of the two documents
 * of the A/A rung, and the A/A ratio with and without the time of the collections.
 */
function traceLines(trace: Trace, arity: number, aaIndex: number): string[] {
  const perCall = (arm: TraceArm): number => sum(arm.gcMs.flat()) / (arm.gcMs.flat().length * arm.calls);
  const clean = (arm: TraceArm, round: number): number =>
    median((arm.ns[round] as number[]).map((ns, pass) => ns - ((arm.gcMs[round] as number[])[pass] as number) * 1e6 / arm.calls));
  const ratio = (first: TraceArm, second: TraceArm, of: (arm: TraceArm, round: number) => number): string =>
    median(first.ns.map((_, round) => of(second, round) / of(first, round))).toFixed(3);
  const plain = (arm: TraceArm, round: number): number => median(arm.ns[round] as number[]);
  const lines = [
    "",
    "Collections of V8 in the timed passes (K302). A collection counts in the pass where it starts.",
    `The collections between two passes: ${trace.between.count}, ${trace.between.ms.toFixed(1)} ms.`,
    "",
    "| Walk | First 4N document: scavenges, others | Collection time per call (ms) | Second 4N document: scavenges, others | Collection time per call (ms) | A/A | A/A without the collections |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (let w = 0; w * arity < trace.arms.length; w += 1) {
    const first = trace.arms[w * arity + aaIndex] as TraceArm;
    const second = trace.arms[w * arity + arity - 1] as TraceArm;
    lines.push(
      `| \`${first.walk}\` | ${sum(first.minor.flat())}, ${sum(first.other.flat())} | ${perCall(first).toFixed(3)} | ${sum(second.minor.flat())}, ${sum(second.other.flat())} | ${perCall(second).toFixed(3)} | ${ratio(first, second, plain)} | ${ratio(first, second, clean)} |`,
    );
  }
  return lines;
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

async function measure(): Promise<void> {
  const kernel: Kernel = await import("../src/index.ts");
  const base = Number(process.argv[2] ?? BASE);
  const rounds = Number(process.argv[3] ?? 30);
  if (!Number.isInteger(base) || base < 1 || !Number.isInteger(rounds) || rounds < 1) throw new Error("Give whole numbers of levels and rounds.");
  const started = performance.now();
  const name = process.env["LADDER_RUN"] ?? "1";
  const world = { kinds: kernel.formulaKinds(), defaults: {} };
  // The machine of the deep trees: the standard machine with a depth limit above the deepest rung. Thus `check` reads
  // the whole tree at each rung (K255).
  const deep = { ...kernel.STD_MACHINE, maxDepth: Number.MAX_SAFE_INTEGER };
  // The nest of binders is deeper than the default limit of the depth, thus its machine has no such limit (K257).
  const formulas = { ...kernel.formulaMachine(), maxDepth: Number.MAX_SAFE_INTEGER };
  // The wide operator applies an operation of the host, thus its machine has that operation (K267).
  const wideFormulas = kernel.formulaMachine({ ops: { add: (...terms: number[]) => terms.length } });
  const levels = STEPS.map((step) => step * base);
  // The arms of each walk: the four rungs, then the second document of the rung AA_STEP.
  const calls = [...STEPS.map((step) => 8 / step), 8 / AA_STEP];
  const steps = [...STEPS, AA_STEP];
  const aaIndex = STEPS.indexOf(AA_STEP);
  let visits = 0;
  /** One walk: its name, the document of a rung, the call, and the work of one call for the table. */
  interface Walk {
    readonly name: string;
    readonly make: (levels: number) => unknown;
    readonly call: (doc: unknown) => number;
    readonly work?: (doc: unknown) => number;
    /** The calls of one pass, as a multiple of the calls of its rung. The default is 1. */
    readonly repeat?: number;
  }
  const quarter = (n: number): number => Math.max(1, Math.round(n / 4));
  const walks: readonly Walk[] = [
    // The walk of the claim: the references of a document.
    { name: "refsOf", make: chain, call: (doc) => kernel.refsOf(world, doc).length },
    // The walk under refsOf, with a visit that only counts.
    {
      name: "walk",
      make: chain,
      call: (doc) => {
        visits = 0;
        kernel.walk(world, doc, () => {
          visits += 1;
        });
        return visits;
      },
    },
    // `check` of a deep tree: the first walk and the graph of attribute instances (K255, TREE.GRAPH-DEPTH). A panel costs
    // more than a level of the chain, thus a rung of n levels has n / 4 panels. The work is the count of the edges of the graph.
    { name: "check tree", make: (n) => panels(quarter(n), false), call: (doc) => kernel.check(deep, doc).length, work: (doc) => kernel.attributeGraph(deep, doc).edges.length },
    // The same tree, and the root reads the JSON of its first child.
    { name: "check tree ref", make: (n) => panels(quarter(n), true), call: (doc) => kernel.check(deep, doc).length, work: (doc) => kernel.attributeGraph(deep, doc).edges.length },
    // A wide tree: n / 4 references to one node of n / 4 boxes. Each reference reads one JSON vertex (K256, TREE.GRAPH-JSON).
    { name: "check shared", make: (n) => shared(quarter(n)), call: (doc) => kernel.check(deep, doc).length, work: (doc) => kernel.attributeGraph(deep, doc).edges.length },
    // A list of n / 4 children, thus the previous sibling of each child comes from its index (K267, D204).
    { name: "check siblings", make: (n) => siblings(quarter(n)), call: (doc) => kernel.check(deep, doc).length, work: (doc) => kernel.attributeGraph(deep, doc).edges.length },
    // The compilation of a document with n parts at one level (K267, PLAN.WIDE).
    ...(["fn", "operator", "let"] as const).map((form): Walk => ({
      name: `prepare wide ${form}`,
      make: (n) => wide(form, form === "fn" ? FN_WIDTH * n : form === "let" ? quarter(n) : n),
      ...(form === "fn" ? { repeat: FN_CALLS } : {}),
      call: (doc) => {
        kernel.prepare(wideFormulas, doc);
        return 1;
      },
    })),
    // The names of the scope rules, through the check and the type check (K257, D201). A step of the type check costs
    // more than a level of the chain, thus a rung of n levels has n / 4 steps or binders (D209).
    { name: "typeCheck of steps", make: (n) => sequence(quarter(n)), call: (doc) => kernel.typeCheck(kernel.STD_MACHINE, doc).places.length },
    { name: "typeCheck of binders", make: (n) => binders(quarter(n)), call: (doc) => kernel.typeCheck(formulas, doc, { declaredType: "lit" }).places.length },
    // Values that share their parts (K259, D207). The two values of docEquals are equal, thus the walk reads each pair.
    {
      name: "docEquals shared",
      make: (n) => [sharedValue(n, 1), sharedValue(n, 1)],
      call: (doc) => (kernel.docEquals((doc as readonly unknown[])[0], (doc as readonly unknown[])[1]) ? 1 : 0),
    },
    { name: "encodeValue shared", make: (n) => sharedValue(n, Number.NaN), call: (doc) => (kernel.encodeValue({}, doc) === undefined ? 0 : 1) },
  ];
  const docs = walks.map((walk) => steps.map((step) => walk.make(step * base)));
  const results: WalkRun[] = [];
  // arms[walk * steps.length + doc]
  // With a fault, one call walks step^(s-1) times the levels of its rung, so the slope over the rungs is s.
  const fault = injectedSlope();
  const callOf = (walk: Walk, step: number): ((doc: unknown) => number) => {
    if (fault === undefined) return walk.call;
    const more = step ** (fault - 1) - 1;
    const times = Math.floor(more);
    const rest = Math.round(step * base * (more - times));
    return times === 0 && rest === 0 ? walk.call : faulted(walk.call, times, rest === 0 ? undefined : walk.make(rest));
  };
  const arms = walks.flatMap((walk, w) => (docs[w] as unknown[]).map((doc, d) => ({ w, d, calls: (calls[d] as number) * (walk.repeat ?? 1), call: callOf(walk, steps[d] as number), doc })));
  // The documents settle in the old generation before the first round (D215). The semi-space of 64 MB holds all of
  // them after they are made, and a full collection moves each one in the order of its addresses.
  const gc = exposedGc();
  gc();
  // The record of the collections, with LADDER_TRACE=1 (K302). It starts after the full collection.
  const log = process.env["LADDER_TRACE"] === "1" ? startTrace((WARM_ROUNDS + rounds) * PASSES * arms.length) : undefined;
  // times[arm][round] in nanoseconds for one call
  const times: number[][] = arms.map(() => []);
  for (let round = 0; round < WARM_ROUNDS + rounds; round += 1) {
    const passes: number[][] = arms.map(() => []);
    for (let pass = 0; pass < PASSES; pass += 1) {
      for (const index of orderOf(name, round, pass, arms.length)) {
        const arm = arms[index] as (typeof arms)[number];
        const count = arm.calls;
        // Each pass starts with the same heap (K302). The trace counts this collection between two passes.
        gc();
        const opened = log === undefined ? 0 : performance.now();
        const start = process.hrtime.bigint();
        for (let call = 0; call < count; call += 1) arm.call(arm.doc);
        const ns = Number(process.hrtime.bigint() - start) / count;
        if (log !== undefined) recordPass(log, opened, index, ns);
        (passes[index] as number[]).push(ns);
      }
    }
    if (round >= WARM_ROUNDS) passes.forEach((samples, index) => (times[index] as number[]).push(median(samples)));
  }
  if (log !== undefined) await stopTrace(log);
  const trace = log === undefined ? undefined : traceOf(log, arms, walks.map((walk) => walk.name), steps, rounds);
  // The memory phase (K209, D105). It starts after all timed rounds, thus the timed passes keep the conditions of D97.
  const memoryStarted = performance.now();
  const empty = (): number => 0;
  // bytes[arm][round]: the bytes of one call, less the bytes of an empty measure in the same round
  const bytes: number[][] = arms.map(() => []);
  const bases: number[] = [];
  for (let round = 0; round < WARM_ROUNDS + rounds; round += 1) {
    const passes: number[][] = arms.map(() => []);
    const base: number[] = [];
    for (let pass = 0; pass < PASSES; pass += 1) {
      base.push(allocated(gc, empty));
      for (const index of orderOf(name, round, pass, arms.length)) {
        const arm = arms[index] as (typeof arms)[number];
        (passes[index] as number[]).push(allocated(gc, () => arm.call(arm.doc)));
      }
    }
    if (round < WARM_ROUNDS) continue;
    const zero = median(base);
    bases.push(zero);
    passes.forEach((samples, index) => (bytes[index] as number[]).push(median(samples) - zero));
  }
  const memorySeconds = fixed((performance.now() - memoryStarted) / 1000, 1);
  walks.forEach((walk, w) => {
    const of = (d: number): number[] => times[w * steps.length + d] as number[];
    const ofBytes = (d: number): number[] => bytes[w * steps.length + d] as number[];
    const slopes: number[] = [];
    const aa: number[] = [];
    const byteSlopes: number[] = [];
    const byteAa: number[] = [];
    for (let round = 0; round < rounds; round += 1) {
      slopes.push(slope(levels, STEPS.map((_, d) => of(d)[round] as number)));
      aa.push((of(steps.length - 1)[round] as number) / (of(aaIndex)[round] as number));
      byteSlopes.push(slope(levels, STEPS.map((_, d) => ofBytes(d)[round] as number)));
      byteAa.push((ofBytes(steps.length - 1)[round] as number) / (ofBytes(aaIndex)[round] as number));
    }
    const counts = STEPS.map((_, d) => (walk.work ?? walk.call)((docs[w] as unknown[])[d]));
    const ns = STEPS.map((_, d) => median(of(d)));
    results.push({ name: walk.name, ns, slopes, aa, counts, bytes: STEPS.map((_, d) => median(ofBytes(d))), byteSlopes, byteAa });
  });
  const run: LadderRun = {
    run: name,
    ci: process.env["GITHUB_RUN_ID"] === undefined ? undefined : `${process.env["GITHUB_RUN_ID"]}/${process.env["GITHUB_RUN_ATTEMPT"] ?? "1"}`,
    cpu: cpus()[0]?.model.trim() ?? "an unknown CPU",
    node: process.version,
    levels,
    rounds,
    passes: PASSES,
    seconds: fixed((performance.now() - started) / 1000, 1),
    memorySeconds,
    young: youngMb(),
    baseBytes: median(bases),
    walks: results,
    ...(trace === undefined ? {} : { trace }),
  };
  const lines = [
    `### Ladder run ${run.run}`,
    "",
    `${run.cpu}, Node ${run.node}. ${rounds} rounds of ${PASSES} passes, after ${WARM_ROUNDS} rounds to warm up. The ladder took ${run.seconds} s.`,
    `Young generation: ${run.young} MB (D215). The slope is the median of the rounds. The verdict reads the distribution-free 90 % interval of that median (D215).`,
    "The spread is the 5th to the 95th percentile of the rounds. It shows the noise of one round.",
    "The A/A ratio compares two documents of the same size in the same passes. It must be near 1.",
    "",
    `| Walk | ${levels.map((n) => `${n} levels (ms)`).join(" | ")} | Work at each rung | Slope | 90 % interval | Spread | A/A ratio | Verdict |`,
    `| --- | ${levels.map(() => "---:").join(" | ")} | --- | ---: | ---: | ---: | ---: | --- |`,
  ];
  const measures: Record<string, unknown>[] = [];
  for (const walk of results) {
    const s = summarize(walk);
    const m = memorySummary(walk);
    measures.push({ walk: walk.name, ...s, ms: walk.ns.map((ns) => fixed(ns / 1e6)), memory: { ...m, kb: walk.bytes.map((value) => fixed(value / 1024, 1)) } });
    lines.push(
      `| \`${walk.name}\` | ${walk.ns.map((ns) => (ns / 1e6).toFixed(3)).join(" | ")} | ${walk.counts.join(", ")} | ${s.slope.toFixed(3)} | ${s.low.toFixed(3)} to ${s.high.toFixed(3)} | ${s.p05.toFixed(3)} to ${s.p95.toFixed(3)} | ${s.aa.toFixed(3)} (${s.aaP05.toFixed(3)} to ${s.aaP95.toFixed(3)}) | ${s.verdict} |`,
    );
  }
  lines.push(
    "",
    `The memory phase took ${run.memorySeconds} s, after the timed rounds. Each value is the bytes that one call allocates, less the ${run.baseBytes} bytes of an empty measure.`,
    `The memory verdict is an upper bound only: the upper end of the interval is at most ${UPPER}. A slope under 1 also passes.`,
    "",
    `| Walk | ${levels.map((n) => `${n} levels (KB)`).join(" | ")} | Bytes per level at ${levels[levels.length - 1]} | Slope | 90 % interval | Spread | A/A ratio | Verdict |`,
    `| --- | ${levels.map(() => "---:").join(" | ")} | ---: | ---: | ---: | ---: | ---: | --- |`,
  );
  for (const walk of results) {
    const m = memorySummary(walk);
    const top = walk.bytes[walk.bytes.length - 1] as number;
    lines.push(
      `| \`${walk.name}\` | ${walk.bytes.map((value) => (value / 1024).toFixed(1)).join(" | ")} | ${(top / (levels[levels.length - 1] as number)).toFixed(1)} | ${m.slope.toFixed(3)} | ${m.low.toFixed(3)} to ${m.high.toFixed(3)} | ${m.p05.toFixed(3)} to ${m.p95.toFixed(3)} | ${m.aa.toFixed(3)} (${m.aaP05.toFixed(3)} to ${m.aaP95.toFixed(3)}) | ${m.verdict} |`,
    );
  }
  if (trace !== undefined) lines.push(...traceLines(trace, steps.length, aaIndex));
  writeSummary(lines);
  process.stdout.write(`MEASURE ${JSON.stringify({ id: "STATIC.LINEAR", run: run.run, ci: run.ci, levels, rounds, seconds: run.seconds, walks: measures })}\n`);
  const out = process.env["LADDER_JSON"];
  if (out !== undefined && out !== "") writeFileSync(out, `${JSON.stringify(run)}\n`);
}

/** This function tells if a run counts: the A/A band of each walk contains 1. Else the run measured the runner. */
function counts(run: LadderRun): boolean {
  return run.walks.every((walk) => quantile(walk.aa, 0.05) <= 1 && quantile(walk.aa, 0.95) >= 1);
}

/** This function gives the record of a margin for the line `MEASURE`. JSON has no NaN and no infinity, thus they give no number. */
function marginRecord(margin: Margin): Record<string, unknown> {
  return { edge: margin.edge, distance: fixed(margin.distance), ...(Number.isFinite(margin.spreads) ? { ...(Number.isFinite(margin.spread) ? { spread: fixed(margin.spread, 4) } : {}), spreads: fixed(margin.spreads, 1), from: margin.from } : {}) };
}

/** This function gives the name of a run: its CI run id and attempt, and its place in the matrix. */
function runName(run: LadderRun): string {
  return run.ci === undefined ? run.run : `${run.ci} (${run.run})`;
}

/** This function pools the rounds of the runs that count and gives the verdict of each walk. */
function merge(files: readonly string[]): void {
  if (files.length === 0) throw new Error("Give the JSON files of the runs.");
  const all = files.map((file) => JSON.parse(readFileSync(file, "utf8")) as LadderRun);
  const runs = all.filter(counts);
  const names = all[0]?.walks.map((walk) => walk.name) ?? [];
  const sizes = all[0]?.levels ?? [];
  const lines = [
    `### Ladder verdict of ${runs.length} counted runs of ${all.length}`,
    "",
    `Levels ${all[0]?.levels.join(", ")}. A run counts only when the A/A band of each walk contains 1.0. The band is the 5th to the 95th percentile of the rounds.`,
    "",
    `| Run | CPU | Time (s) | ${names.map((name) => `A/A band of \`${name}\``).join(" | ")} | Counts |`,
    `| --- | --- | ---: | ${names.map(() => "---:").join(" | ")} | --- |`,
  ];
  for (const run of all) {
    const bands = run.walks.map((walk) => `${quantile(walk.aa, 0.05).toFixed(3)} to ${quantile(walk.aa, 0.95).toFixed(3)}`);
    lines.push(`| ${runName(run)} | ${run.cpu} | ${run.seconds} | ${bands.join(" | ")} | ${counts(run) ? "yes" : "no: replace it"} |`);
  }
  lines.push(
    "",
    "The pooled interval is the distribution-free 90 % interval of the median of all rounds of the counted runs (D215). The verdict reads it.",
    "The interval of the runs is the mean of the medians of the counted runs, plus or minus t times the standard error (90 %).",
    `The claim is linear when the pooled interval meets the band ${(1 - BAND).toFixed(3)} to ${(1 + BAND).toFixed(3)} (D205), and its upper end is less than ${UPPER}.`,
    "",
    "| Walk | Slope of each counted run | Pooled slope | Pooled 90 % interval | Interval of the runs | Pooled A/A (90 %) | Margin to the nearest edge | Verdict |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |",
  );
  const measures: Record<string, unknown>[] = [];
  const blocks: string[] = runs.length === 0 ? ["No run counts."] : [];
  const sights: string[] = [];
  const thin: string[] = [];
  const readMargin = (what: string, passes: boolean, margin: Margin): string => {
    if (passes && isThin(margin)) thin.push(`${what} is ${marginText(margin)}.`);
    return marginText(margin);
  };
  // The walks of the counted runs for each name. The memory slopes come from the same counted runs (D105).
  const groups = names
    .map((name) => ({
      name,
      of: runs.map((run) => {
        const walk = run.walks.find((item) => item.name === name);
        if (walk === undefined) throw new Error(`The run ${runName(run)} has no walk ${name}.`);
        return walk;
      }),
    }))
    .filter((group) => group.of.length > 0);
  for (const group of groups) {
    const { name, of } = group;
    const pooled = summarize({ slopes: of.flatMap((walk) => walk.slopes), aa: of.flatMap((walk) => walk.aa) });
    const medians = of.map((walk) => median(walk.slopes));
    const { mean, half } = runsInterval(medians);
    if (pooled.verdict !== "linear") blocks.push(`${name} is ${pooled.verdict}: ${pooled.low.toFixed(3)} to ${pooled.high.toFixed(3)}.`);
    const margin = marginOf(pooled, of.map((walk) => walk.slopes), { bandTop: 1 + BAND, bandBottom: 1 - BAND, upper: UPPER }, { ratios: of.map((walk) => walk.aa), sizes });
    const marginCell = readMargin(`The time of ${name}`, pooled.verdict === "linear", margin);
    sights.push(`${name} ${seenTime(pooled.low, pooled.high).toFixed(2)} on time`);
    measures.push({ walk: name, seen: seenTime(pooled.low, pooled.high), margin: marginRecord(margin), ...pooled, runs: medians.map((value) => fixed(value)), mean: fixed(mean), half: fixed(half) });
    lines.push(
      `| \`${name}\` | ${medians.map((value) => value.toFixed(3)).join(", ")} | ${pooled.slope.toFixed(3)} | ${pooled.low.toFixed(3)} to ${pooled.high.toFixed(3)} | ${mean.toFixed(3)} ± ${half.toFixed(3)} | ${pooled.aa.toFixed(3)} (${pooled.aaP05.toFixed(3)} to ${pooled.aaP95.toFixed(3)}) | ${marginCell} | ${pooled.verdict} |`,
    );
  }
  lines.push(
    "",
    "The memory slopes are the slopes of log bytes against log n. They come from the same counted runs, and they pool in the same way.",
    `The memory verdict is an upper bound only. The claim holds when the upper end of the pooled interval is at most ${UPPER}. A slope under 1 also passes.`,
    "",
    "| Walk | Bytes at each rung (median of the runs) | Memory slope of each counted run | Pooled slope | Pooled 90 % interval | Interval of the runs | Pooled A/A (90 %) | Margin to the bound | Verdict |",
    "| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |",
  );
  groups.forEach(({ name, of }, index) => {
    const pooled = memorySummary({ byteSlopes: of.flatMap((walk) => walk.byteSlopes), byteAa: of.flatMap((walk) => walk.byteAa) });
    const medians = of.map((walk) => median(walk.byteSlopes));
    const { mean, half } = runsInterval(medians);
    const rungs = (all[0]?.levels ?? []).map((_, d) => median(of.map((walk) => walk.bytes[d] as number)));
    if (pooled.verdict !== "at most linear") blocks.push(`The memory of ${name} is ${pooled.verdict}: the upper end is ${pooled.high.toFixed(3)}.`);
    const margin = marginOf(pooled, of.map((walk) => walk.byteSlopes), { upper: UPPER }, { ratios: of.map((walk) => walk.byteAa), sizes });
    const marginCell = readMargin(`The memory of ${name}`, pooled.verdict === "at most linear", margin);
    sights.push(`${name} ${seenMemory(pooled.low, pooled.high).toFixed(2)} on memory`);
    const record = measures[index] as Record<string, unknown>;
    record["memory"] = { seen: seenMemory(pooled.low, pooled.high), margin: marginRecord(margin), ...pooled, runs: medians.map((value) => fixed(value)), mean: fixed(mean), half: fixed(half), bytes: rungs.map((value) => Math.round(value)) };
    lines.push(
      `| \`${name}\` | ${rungs.map((value) => Math.round(value)).join(", ")} | ${medians.map((value) => value.toFixed(3)).join(", ")} | ${pooled.slope.toFixed(3)} | ${pooled.low.toFixed(3)} to ${pooled.high.toFixed(3)} | ${mean.toFixed(3)} ± ${half.toFixed(3)} | ${pooled.aa.toFixed(3)} (${pooled.aaP05.toFixed(3)} to ${pooled.aaP95.toFixed(3)}) | ${marginCell} | ${pooled.verdict} |`,
    );
  });
  const gateLine = `Gate (report only, D164): ${blocks.length === 0 ? "pass." : `block. ${blocks.join(" ")}`}`;
  lines.push("", gateLine, `Smallest slope that gives a block: ${sights.join(", ")}. Under that size: no read.`);
  lines.push(
    thin.length === 0
      ? `Margins (D343): each walk that passes is at least ${LEAST_SPREADS} spread of its runs from the nearest edge, or it has no spread to read.`
      : `Margins (D343): too thin, the next runs can block by chance. ${thin.join(" ")}`,
  );
  writeSummary(lines);
  // A block of the report-only gate gives a warning on the pull request, thus a green check does not hide it (K225, D182).
  // Only the real pool sets LADDER_ANNOTATE, because the flip rows block on purpose.
  if (blocks.length > 0 && process.env["LADDER_ANNOTATE"] === "1") {
    process.stdout.write(`::warning title=Ladder gate (report only)::${gateLine.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A")}\n`);
  }
  if (process.env["LADDER_BLOCK"] === "1") process.exitCode = blocks.length > 0 ? 3 : thin.length > 0 ? 4 : 0;
  const excluded = all.filter((run) => !counts(run)).map(runName);
  process.stdout.write(`MEASURE ${JSON.stringify({ id: "STATIC.LINEAR", counted: runs.map(runName), excluded, walks: measures })}\n`);
}

/** This function gives the size of the new space of V8 in this process, in MB. */
function youngMb(): number {
  const space = getHeapSpaceStatistics().find((item) => item.space_name === "new_space");
  return space === undefined ? Number.NaN : fixed(space.space_size / 2 ** 20, 1);
}

// A test imports the order of the arms, thus only the start of this file as a script measures or merges.
if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  if (process.argv[2] === "merge") merge(process.argv.slice(3));
  else if (YOUNG_FLAGS.every((flag) => process.execArgv.includes(flag))) await measure();
  else {
    // The size of the young generation is a flag of the start of V8, thus the script starts itself again with it (D215).
    const child = spawnSync(process.execPath, [...process.execArgv, ...YOUNG_FLAGS, ...process.argv.slice(1)], { stdio: "inherit" });
    if (child.error !== undefined) throw child.error;
    process.exitCode = child.status ?? 1;
  }
}
