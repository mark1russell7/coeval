/*
 * The margin of a passing walk of the ladder to the nearest edge of its verdict (D343).
 *
 * A gate near its bound passes or blocks by chance: three runs of one commit gave the upper ends 1.195, 1.201 and 1.207
 * against the bound 1.2. The verdict of one run does not show that. Thus the merge of the ladder also reads how far each
 * walk is from the edge, in units of the spread of its runs. A margin under 1 spread fails before a block happens.
 */
import { median, sd } from "@mark1russell7/rigor-statistics";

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
  /** The standard deviation of the medians of the runs. It is NaN with fewer than two runs. */
  readonly spread: number;
  /** The distance in spreads. It is NaN with fewer than two runs. */
  readonly spreads: number;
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
 * This function gives the margin of the pooled interval of one walk to the nearest edge.
 *
 * @param interval - The pooled interval, as the verdict reads it.
 * @param runs - The slopes of each counted run.
 * @param edges - The edges of the verdict. The memory verdict has only the bound of the upper end.
 * @returns The margin.
 */
export function marginOf(
  interval: { readonly low: number; readonly high: number },
  runs: readonly (readonly number[])[],
  edges: Edges | { readonly upper: number },
): Margin {
  const spread = runs.length < 2 ? Number.NaN : sd(runs.map((slopes) => median(slopes)));
  const all: Pick<Margin, "edge" | "distance">[] = [{ edge: "upper bound", distance: edges.upper - interval.high }];
  if ("bandTop" in edges) all.push({ edge: "band top", distance: edges.bandTop - interval.low }, { edge: "band bottom", distance: interval.high - edges.bandBottom });
  const nearest = all.reduce((best, item) => (item.distance < best.distance ? item : best));
  return { ...nearest, spread, spreads: inSpreads(nearest.distance, spread) };
}

/** This function tells if a margin is too thin: the next set of runs can give a block by chance. No spread gives no read. */
export function isThin(margin: Margin): boolean {
  return margin.spreads < LEAST_SPREADS;
}

/** This function gives the text of a margin for the table. */
export function marginText(margin: Margin): string {
  const distance = `${margin.distance.toFixed(3)} to the ${margin.edge}`;
  if (Number.isNaN(margin.spreads)) return `${distance}, no spread`;
  return `${distance}, ${Number.isFinite(margin.spreads) ? `${margin.spreads.toFixed(1)} spreads` : "no variation"}`;
}
