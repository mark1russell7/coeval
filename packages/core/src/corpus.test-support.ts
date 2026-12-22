/*
 * The parts of a seeded property test (K207, D96). Only the tests import this file. The index of the package does not
 * export it, and the npm package does not hold it.
 *
 * A property test examines a corpus: the documents of the indexes 0 up to a count, each from its seed. CI raises the
 * count, thus a test of the whole corpus can pass its timeout on a slow runner. `corpus` splits the indexes into parts
 * of a fixed size. Each part is one test with the name of the part, and a last test examines the totals of all parts.
 * The parts give the same indexes in the same order as one loop, thus the corpus does not change.
 *
 * The name of each test stays a literal at the call site: `it("[ID] text, " + part.name, ...)`. Thus the gate of
 * `spec.test.ts` finds the ID.
 *
 * Each property test takes its count from `scaled` and its seeds from `seedAt` (D337). Thus two variables of the
 * environment control all of them: `COEVAL_SCALE` and `COEVAL_SEED`. The night job sets both.
 */

/**
 * The variables of the environment. The source project of the package has no types of Node.js, thus this file names the
 * one part of `process` that it reads.
 */
const ENV: Readonly<Record<string, string | undefined>> =
  (globalThis as { readonly process?: { readonly env: Readonly<Record<string, string | undefined>> } }).process?.env ?? {};

/**
 * This function reads a whole number, 1 or more, from the environment. A bad text throws an error. Thus a wrong value
 * does not give a run with no documents.
 */
function wholeOf(name: string): number {
  const text = ENV[name];
  if (text === undefined || text === "") return 1;
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`${name} must be a whole number, 1 or more. It is ${text}.`);
  return value;
}

/** The seed of the run, from `COEVAL_SEED`. The default is 1. A failure occurs again with the same seed and scale. */
export const RUN_SEED: number = wholeOf("COEVAL_SEED");

/** The scale of the run, from `COEVAL_SCALE`. The default is 1. */
export const RUN_SCALE: number = wholeOf("COEVAL_SCALE");

/** `true` when the run has the default seed and scale. A test with an exact count of its corpus examines it only then. */
export const DEFAULT_RUN: boolean = RUN_SEED === 1 && RUN_SCALE === 1;

/**
 * This function gives the floor of a count that a corpus reaches. With the default run, it is the floor itself. With
 * other seeds the counts differ, thus the floor is a quarter of it.
 */
export function floorOf(floor: number): number {
  return DEFAULT_RUN ? floor : Math.floor(floor / 4);
}

/** The distance between the seeds of two runs. It is a prime number, larger than each corpus of one run. */
const RUN_STEP = 1_000_003;

/**
 * This function gives the count of documents of a property test, times `COEVAL_SCALE`.
 *
 * @param local - The count of a local run.
 * @param ci - The count in CI. The default is the local count.
 */
export function scaled(local: number, ci: number = local): number {
  return (ENV["GITHUB_ACTIONS"] === "true" ? ci : local) * RUN_SCALE;
}

/**
 * This function gives the seed of one document. With the default seed of the run, it is `base` plus `index`. Another
 * seed of the run gives other documents.
 *
 * @param base - The first seed of the property test.
 * @param index - The index of the document in its corpus. The default is 0.
 */
export function seedAt(base: number, index = 0): number {
  return base + index + (RUN_SEED - 1) * RUN_STEP;
}

/** One part of a corpus: the indexes from `start` up to `end`, without `end`, in order. */
export interface CorpusPart {
  /** The name of the part for the name of its test, for example `part 2 of 4`. */
  readonly name: string;
  /** The first index of the part. */
  readonly start: number;
  /** The index after the last index of the part. */
  readonly end: number;
  /**
   * This function gives the indexes of the part in order. The part is finished when a loop gets to its end. A loop
   * that stops with `break` or an error does not finish the part. A second loop over the part throws an error.
   */
  [Symbol.iterator](): Iterator<number>;
}

/** The parts of a corpus, in the order of their indexes. */
export interface Corpus {
  /** The number of indexes of the corpus. */
  readonly count: number;
  /** The parts. Each part holds `size` indexes, and the last part can hold fewer. */
  readonly parts: readonly CorpusPart[];
  /**
   * This function gives the names of the parts that did not finish. A last test examines it before the totals. Then a
   * filter that skips a part, or a part that fails, does not give wrong totals.
   */
  unfinished(): readonly string[];
}

/**
 * This function splits the indexes 0 up to `count` into parts of `size` indexes, in order.
 *
 * @param count - The number of indexes: a whole number, 0 or more.
 * @param size - The number of indexes of each part: a whole number, 1 or more.
 * @returns The parts, and the names of the parts that did not finish.
 */
export function corpus(count: number, size: number): Corpus {
  if (!Number.isInteger(count) || count < 0) throw new RangeError(`The count of a corpus must be a whole number, 0 or more. It is ${count}.`);
  if (!Number.isInteger(size) || size < 1) throw new RangeError(`The size of a part must be a whole number, 1 or more. It is ${size}.`);
  const total = Math.ceil(count / size);
  const started = new Set<string>();
  const finished = new Set<string>();
  const parts: CorpusPart[] = [];
  for (let at = 0; at < total; at += 1) {
    const start = at * size;
    const end = Math.min(count, start + size);
    const name = `part ${at + 1} of ${total}`;
    parts.push({
      name,
      start,
      end,
      *[Symbol.iterator](): Generator<number, void, undefined> {
        // The totals count each part one time, thus a second loop is an error.
        if (started.has(name)) throw new Error(`The ${name} of the corpus already started. A part runs one time.`);
        started.add(name);
        for (let index = start; index < end; index += 1) yield index;
        finished.add(name);
      },
    });
  }
  return { count, parts, unfinished: () => parts.filter((part) => !finished.has(part.name)).map((part) => part.name) };
}

/**
 * This function gives the items of a stream in the order of their indexes. Use it when one source of random numbers
 * makes the items one after the other. It uses the function `make` one time for each index, in the order 0, 1, 2.
 * Thus a part that starts at a later index gets the same items as one loop.
 *
 * @param make - The function that makes the item of an index. It can advance a shared state, for example a `Random`.
 * @returns A function that gives the item of an index. It first makes each earlier item that it did not make.
 */
export function inOrder<T>(make: (index: number) => T): (index: number) => T {
  const items: T[] = [];
  return (index) => {
    if (!Number.isInteger(index) || index < 0) throw new RangeError(`The index of a stream must be a whole number, 0 or more. It is ${index}.`);
    while (items.length <= index) items.push(make(items.length));
    return items[index] as T;
  };
}
