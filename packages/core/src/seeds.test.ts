import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

const packages = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The suites that keep fixed seeds, with the reason. */
const FIXED: Readonly<Record<string, string>> = {
  "core/src/graph.test.ts": "One digest pins the answers of 600 graphs.",
  "site/src/lib/motion.test.ts": "The bound of the texts with brackets belongs to its 200 documents.",
};

/** This function tells if a test text draws random documents. */
const draws = (text: string): boolean => /\b(?:generate|random|agreeSchedule|fc\.assert|fc\.sample)\(/.test(text);

/** This function gives the faults of a test text: a seed or a count that the night job does not control. */
function seedFaults(text: string): string[] {
  const own = [...text.matchAll(/process\.env(?:\.|\[")(\w+)/g)].map((match) => match[1] ?? "").filter((name) => /SEED|COUNT|SCALE/.test(name) && name !== "COEVAL_SEED");
  const shared = /\bseedAt\(/.test(text) || /\bseedsFrom\(process\.env\["COEVAL_SEED"\]/.test(text);
  return [...own.map((name) => `reads ${name}`), ...(draws(text) && !shared ? ["draws documents without COEVAL_SEED"] : [])];
}

describe("the seeds of the property suites", () => {
  it("[SPEC.SEEDS] each suite that draws documents takes its seed from COEVAL_SEED", () => {
    const files = readdirSync(packages, { recursive: true, encoding: "utf8" })
      .map((name) => name.replaceAll("\\", "/"))
      .filter((name) => /^[^/]+\/src\/.*\.test\.tsx?$/.test(name) && name !== "core/src/seeds.test.ts");
    const texts = new Map(files.map((name) => [name, readFileSync(join(packages, name), "utf8")] as const));
    expect([...texts.values()].filter(draws).length).toBeGreaterThan(30);
    expect([...texts].flatMap(([name, text]) => (name in FIXED ? [] : seedFaults(text).map((fault) => `${name} ${fault}`)))).toEqual([]);
    // A suite that no longer has a fault leaves the list.
    expect(Object.keys(FIXED).filter((name) => seedFaults(texts.get(name) ?? "").length === 0)).toEqual([]);
  });

  it("finds a fixed seed and an own variable, and lets a shared seed pass", () => {
    expect(seedFaults("generate(world, { seed: index })")).toEqual(["draws documents without COEVAL_SEED"]);
    expect(seedFaults('const COUNT = Number(process.env["COEVAL_LAWS_COUNT"] ?? 300);')).toEqual(["reads COEVAL_LAWS_COUNT"]);
    expect(seedFaults("generate(world, { seed: seedAt(1, index) })")).toEqual([]);
    expect(seedFaults('fc.assert(law, { seed: seedsFrom(process.env["COEVAL_SEED"], [53])[0] })')).toEqual([]);
  });

  /** This function loads the module again with the variables of a run. */
  const runOf = async (seed: string, scale: string, actions = "") => {
    vi.resetModules();
    vi.stubEnv("COEVAL_SEED", seed);
    vi.stubEnv("COEVAL_SCALE", scale);
    vi.stubEnv("GITHUB_ACTIONS", actions);
    try {
      const { DEFAULT_RUN, floorOf, scaled, seedAt } = await import("./corpus.test-support.ts");
      return { DEFAULT_RUN, floor: floorOf(100), count: scaled(300, 2000), seeds: [seedAt(5), seedAt(5, 2)] };
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  };

  it("keeps the documents of the default run, and gives other documents and counts to each other run", async () => {
    expect(await runOf("", "")).toEqual({ DEFAULT_RUN: true, floor: 100, count: 300, seeds: [5, 7] });
    expect(await runOf("1", "1", "true")).toEqual({ DEFAULT_RUN: true, floor: 100, count: 2000, seeds: [5, 7] });
    expect(await runOf("3", "10", "true")).toEqual({ DEFAULT_RUN: false, floor: 25, count: 20_000, seeds: [2_000_011, 2_000_013] });
  });

  it("refuses a seed or a scale that is not a whole number of 1 or more", async () => {
    for (const bad of ["0", "-1", "1.5", "x"]) {
      await expect(runOf(bad, "1")).rejects.toThrow("COEVAL_SEED must be a whole number, 1 or more.");
      await expect(runOf("1", bad)).rejects.toThrow("COEVAL_SCALE must be a whole number, 1 or more.");
    }
  });
});
