/*
 * The margin of a passing walk of the ladder to the nearest edge of its verdict (D343).
 *
 * A gate near its bound passes or blocks by chance: three runs of one commit gave the upper ends 1.195, 1.201 and 1.207
 * against the bound 1.2. The verdict of one run does not show that. Thus the merge of the ladder also reads how far each
 * walk is from the edge, in units of the spread of its runs. A margin under 1 spread fails before a block happens.
 *
 * Five runs can agree by chance, and their spread is then too small. Thus the spread has a floor from the A/A pairs of the
 * same runs (D402). An A/A pair has two equal documents, so each difference of its times is noise. The floor only makes a
 * margin smaller. It does not change the verdict of a walk, thus a real slope still blocks.
 */
import { mean, median, noiseFloor } from "@mark1russell7/rigor-statistics";

/** The edges of the time verdict: the band around the slope 1, and the bound of the upper end. */
export interface Edges {
  /** The low end of the interval must be at most this value. */
  readonly bandTop: number;
  /** The high end of the interval must be at least this value. */
  readonly bandBottom: number;
  /** The high end of the interval must be under this value. */
  readonly upper: number;
}

/** The margin of one walk to the nearest edge. */
export interface Margin {
  /** The name of the nearest edge. */
  readonly edge: "band top" | "band bottom" | "upper bound";
  /** The distance of the interval to that edge, in units of the slope. A negative distance is a block. */
  readonly distance: number;
  /** The standard deviation of the medians of the runs, and at least the floor of the A/A pairs. It is NaN with fewer than two runs. */
  readonly spread: number;
  /** The distance in spreads. It is NaN with fewer than two runs. */
  readonly spreads: number;
  /** The source of the spread: the medians of the runs, or the A/A pairs when their noise is larger (D402). */
  readonly from: "runs" | "A/A pairs";
}

/** The A/A pairs of the counted runs. */
export interface AaPairs {
  /** The A/A ratios of the rounds of each counted run. */
  readonly ratios: readonly (readonly number[])[];
  /** The sizes of the rungs that give a slope. */
  readonly sizes: readonly number[];
}

/** The smallest margin that a passing walk can have, in spreads of its runs. */
export const LEAST_SPREADS = 1;

/** This function gives the distance in spreads. Runs with no spread have a margin with no end, on the side of the distance. */
function inSpreads(distance: number, spread: number): number {
  if (Number.isNaN(spread)) return Number.NaN;
  if (spread === 0) return distance === 0 ? 0 : distance * Number.POSITIVE_INFINITY;
  return distance / spread;
}

/**
 * This function gives the noise of the slope of one run, from its A/A pairs (D402).
 *
 * The median log ratio of a run is the difference of two equal rungs, so its true value is 0. The order of the two
 * documents has no meaning, thus each value counts with both signs. The standard deviation then also shows an offset that
 * all runs share. One rung has that noise divided by the root of 2. The least squares line divides the noise of a rung by
 * the root of the sum of the squares of the log sizes around their mean. This reads the same noise at each rung.
 *
 * A round with no bytes in one arm gives no ratio, thus its value does not count. A run with no ratio at all has no
 * known noise. The noise is then infinite, thus the walk does not pass with that run.
 *
 * @param pairs - The A/A pairs of two or more runs.
 * @returns The standard deviation of the slope that the A/A noise alone gives.
 */
export function slopeNoise(pairs: AaPairs): number {
  const known = pairs.ratios.map((ratios) => ratios.filter((ratio) => Number.isFinite(ratio) && ratio > 0));
  if (known.some((ratios) => ratios.length === 0)) return Number.POSITIVE_INFINITY;
  const offsets = known.map((ratios) => median(ratios.map(Math.log)));
  const rung = noiseFloor([...offsets, ...offsets.map((value) => -value)], { k: 1, minimum: 4 }) / Math.SQRT2;
  const logs = pairs.sizes.map(Math.log);
  const center = mean(logs);
  return rung / Math.sqrt(logs.reduce((total, value) => total + (value - center) ** 2, 0));
}

/**
 * This function gives the margin of the pooled interval of one walk to the nearest edge.
 *
 * @param interval - The pooled interval, as the verdict reads it.
 * @param runs - The slopes of each counted run.
 * @param edges - The edges of the verdict. The memory verdict has only the bound of the upper end.
 * @param pairs - The A/A pairs of the same runs. They give the floor of the spread.
 * @returns The margin.
 */
export function marginOf(
  interval: { readonly low: number; readonly high: number },
  runs: readonly (readonly number[])[],
  edges: Edges | { readonly upper: number },
  pairs: AaPairs,
): Margin {
  const ofRuns = runs.length < 2 ? Number.NaN : noiseFloor(runs.map((slopes) => median(slopes)), { k: 1, minimum: 2 });
  const ofPairs = runs.length < 2 ? Number.NaN : slopeNoise(pairs);
  const from = ofPairs > ofRuns ? "A/A pairs" : "runs";
  const spread = from === "runs" ? ofRuns : ofPairs;
  const all: Pick<Margin, "edge" | "distance">[] = [{ edge: "upper bound", distance: edges.upper - interval.high }];
  if ("bandTop" in edges) all.push({ edge: "band top", distance: edges.bandTop - interval.low }, { edge: "band bottom", distance: interval.high - edges.bandBottom });
  const nearest = all.reduce((best, item) => (item.distance < best.distance ? item : best));
  return { ...nearest, spread, spreads: inSpreads(nearest.distance, spread), from };
}

/** This function tells if a margin is too thin: the next set of runs can give a block by chance. No spread gives no read. */
export function isThin(margin: Margin): boolean {
  return margin.spreads < LEAST_SPREADS;
}

/** This function gives the text of a margin for the table. */
export function marginText(margin: Margin): string {
  const distance = `${margin.distance.toFixed(3)} to the ${margin.edge}`;
  if (Number.isNaN(margin.spreads)) return `${distance}, no spread`;
  const spreads = Number.isFinite(margin.spreads) ? `${margin.spreads.toFixed(1)} spreads` : "no variation";
  return `${distance}, ${spreads}${margin.from === "A/A pairs" ? " of the A/A pairs" : ""}`;
}
