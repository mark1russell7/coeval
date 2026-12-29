import { build } from "esbuild";
import { matchesGlob } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { workflowText } from "./workflow-text.ts";

const PACKAGE = fileURLToPath(new URL("..", import.meta.url));
const HOME = "packages/core/";

/** One timed gate: its list of paths, the files that its jobs start, and the data files that no import shows. */
interface Gate {
  readonly workflow: string;
  readonly list: string;
  readonly entries: readonly string[];
  readonly data: readonly string[];
  /** The folder of the inputs, for a gate that reads a part of its imports on purpose. */
  readonly within?: string;
}

const GATES: Readonly<Record<string, Gate>> = {
  // The bench bundles `cases.ts` with the kernel by its file name, so the file is an entry of its own.
  speed: {
    workflow: "bench.yml",
    list: "GATE_PATHS",
    entries: ["bench/paths.ts", "bench/query.ts", "bench/cases.ts", "bench/merge.ts", "bench/models.ts", "bench/speed-read.ts", "bench/esbuild.ts"],
    data: ["bench/limits.json", "bench/changed-results.json", "bench/accepted/263.json", "bench/build-options.json"],
  },
  ladder: { workflow: "measure.yml", list: "LADDER_PATHS", entries: ["bench/ladder.ts"], data: ["bench/build-options.json"] },
  // A change of the kernel alone starts the row "ladder", not the row "plain" (D164).
  plain: { workflow: "measure.yml", list: "PLAIN_PATHS", entries: ["bench/ladder.ts"], data: [], within: "bench/" },
  // The mode run compares two orders of the cases, so a change of the kernel alone does not start it (D98).
  mode: { workflow: "measure.yml", list: "MODE_PATHS", entries: ["bench/mode.ts", "bench/cases.ts"], data: ["bench/limits.json", "bench/build-options.json"], within: "bench/" },
  core: { workflow: "measure.yml", list: "CORE_PATHS", entries: ["src/plan.test.ts", "src/merge.test.ts", "vitest.config.ts"], data: ["bench/build-options.json"] },
};

/** This function gives the lines of a block of text under a key of a workflow. */
function linesOf(workflow: string, key: string): string[] {
  const block = new RegExp(`^( +)${key}: \\|\\n((?:\\1 +.*\\n)+)`, "m").exec(workflow)?.[2];
  if (block === undefined) throw new Error(`The workflow has no list ${key}.`);
  return block.trim().split("\n").map((line) => line.trim());
}

/** This function tells if a file starts a gate. The last pattern that matches the file decides, as in the action `changes`. */
function starts(patterns: readonly string[], file: string): boolean {
  const last = patterns.findLast((pattern) => matchesGlob(file, pattern.replace(/^!/, "")));
  return last !== undefined && !last.startsWith("!");
}

/** This function gives each file of this package that the entries load, by the import graph of esbuild. */
async function loadedBy(entries: readonly string[]): Promise<string[]> {
  const { metafile } = await build({ absWorkingDir: PACKAGE, entryPoints: [...entries], outdir: "out", bundle: true, write: false, metafile: true, platform: "node", format: "esm", packages: "external", logLevel: "error" });
  return Object.keys(metafile.inputs).sort();
}

describe("the paths of the timed gates", () => {
  it.each(Object.entries(GATES))("starts the gate %s for each file that it loads, and for no other file", async (_name, gate) => {
    const patterns = linesOf(workflowText(gate.workflow), gate.list);
    const files = await loadedBy(gate.entries);
    const inputs = [...files.filter((file) => file.startsWith(gate.within ?? "")), ...gate.data];
    expect(files).toEqual(expect.arrayContaining([...gate.entries]));
    expect(inputs.filter((file) => !starts(patterns, HOME + file))).toEqual([]);
    // A name in the list that the gate does not load starts it with no reason.
    const named = patterns.filter((pattern) => /^packages\/core\/(?:bench|src)\/[^*]+$/.test(pattern)).map((pattern) => pattern.slice(HOME.length));
    expect(named.filter((file) => !inputs.includes(file))).toEqual([]);
    // gate-raise.ts reads these three files, because most changes of them change no input of a gate.
    expect(["pnpm-lock.yaml", "packages/core/package.json", `.github/workflows/${gate.workflow}`].filter((file) => starts(patterns, file))).toEqual([]);
  });

  it.each(Object.entries(GATES))("does not start the gate %s for a document, a study or a query language", (_name, gate) => {
    const patterns = linesOf(workflowText(gate.workflow), gate.list);
    const others = ["docs/ROADMAP.md", "packages/core/src/query-sql.ts", "packages/core/src/reactive.ts", "packages/core/src/query-sql.test.ts", "packages/core/bench/chain-memory.ts", "packages/core/bench/series.ts"];
    expect(others.filter((file) => starts(patterns, file))).toEqual([]);
  });

  it("starts for a new file of the kernel, so a file with no pattern is an input", () => {
    for (const { workflow, list } of [GATES["speed"], GATES["ladder"], GATES["core"]].filter((gate) => gate !== undefined)) {
      expect(starts(linesOf(workflowText(workflow), list), "packages/core/src/a-new-file.ts")).toBe(true);
    }
  });
});

describe("a draft starts no timed gate", () => {
  it.each([["bench.yml", "Speed OK"], ["measure.yml", "Measure OK"]])("%s waits for ready, and its check %s is there only then", (file, check) => {
    const text = workflowText(file);
    expect(text).toContain("  pull_request:\n    types: [opened, synchronize, reopened, ready_for_review]\n");
    expect(text).toMatch(/^ {2}changes:\n(?: {4}#.*\n)* {4}if: \$\{\{ !github\.event\.pull_request\.draft \}\}\n/m);
    // The name of the check is not a fixed text. A fixed name on a skipped job is a passed check, and a draft then has it.
    expect(text).toContain(`    name: \${{ github.event.pull_request.draft && 'The gates wait for ready' || '${check}' }}\n    if: \${{ !cancelled() && !github.event.pull_request.draft }}\n`);
    expect(text).not.toContain(`    name: ${check}\n`);
  });
});
