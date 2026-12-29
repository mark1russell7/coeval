import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import options from "./build-options.json" with { type: "json" };
import { gateText, RAISE_GATES, raiseReason, type Lock, type LockReader, type RaiseChange } from "./gate-raise.ts";
import { workflowText } from "./workflow-text.ts";

const PACKAGE = fileURLToPath(new URL("..", import.meta.url));
const LOCKFILE = "pnpm-lock.yaml";
const MANIFEST = "packages/core/package.json";
const MEASURE = ".github/workflows/measure.yml";

/** The programs that the jobs of each gate start. The gate "plain" reads the code of the ladder only, so it is not here. */
const PROGRAMS: Readonly<Record<string, readonly string[]>> = {
  speed: ["bench/paths.ts", "bench/query.ts", "bench/cases.ts", "bench/merge.ts", "bench/speed-read.ts", "bench/esbuild.ts"],
  ladder: ["bench/ladder.ts"],
  mode: ["bench/mode.ts", "bench/cases.ts"],
  core: ["src/plan.test.ts", "src/merge.test.ts", "vitest.config.ts"],
};
/** The program that starts the TypeScript files of a gate. No import shows it. */
const RUNNERS: Readonly<Record<string, readonly string[]>> = { speed: ["tsx"], ladder: ["tsx"], mode: ["tsx"], core: ["vitest"] };

/** This function gives the npm packages that the programs load, by the import graph of esbuild. */
async function packagesOf(programs: readonly string[]): Promise<string[]> {
  const { metafile } = await build({ absWorkingDir: PACKAGE, entryPoints: [...programs], outdir: "out", bundle: true, write: false, metafile: true, platform: "node", format: "esm", packages: "external", logLevel: "error" });
  const paths = Object.values(metafile.inputs).flatMap(({ imports }) => imports.filter(({ external, path }) => external === true && !path.startsWith("node:")).map(({ path }) => path));
  return [...new Set(paths.map((path) => path.split("/").slice(0, path.startsWith("@") ? 2 : 1).join("/")))];
}

/** A change of the files with an older text. Each file has the text of today after the change. */
function change(older: Readonly<Record<string, string>>, now: Readonly<Record<string, string>> = {}): RaiseChange {
  const today = (path: string): string => now[path] ?? readFileSync(join(PACKAGE, "..", "..", path), "utf8");
  return { paths: Object.keys(older), before: (path) => older[path] ?? today(path), after: today };
}

/** This function gives the gates that a change starts. */
const started = (older: RaiseChange, reader?: LockReader): string[] => Object.keys(RAISE_GATES).filter((name) => raiseReason(RAISE_GATES[name]!, older, reader) !== undefined);

/** This function changes a text, and it throws when the text does not hold the part to change. */
function swap(text: string, from: string | RegExp, to: string): string {
  const changed = text.replace(from, to);
  if (changed === text) throw new Error(`The text does not hold ${String(from)}.`);
  return changed;
}

describe("the inputs of a raise", () => {
  it.each(Object.keys(PROGRAMS))("names each npm package that the gate %s loads, and no other", async (name) => {
    expect([...RAISE_GATES[name]!.packages].sort()).toEqual([...new Set([...(await packagesOf(PROGRAMS[name]!)), ...RUNNERS[name]!])].sort());
  });

  it("names only packages that the kernel or the root has in its manifest", () => {
    const manifests = [MANIFEST, "package.json"].map((path) => JSON.parse(readFileSync(join(PACKAGE, "..", "..", path), "utf8")) as Record<string, Record<string, string>>);
    const known = manifests.flatMap((manifest) => ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].flatMap((field) => Object.keys(manifest[field] ?? {})));
    expect(Object.values(RAISE_GATES).flatMap(({ packages }) => packages).filter((name) => !known.includes(name))).toEqual([]);
  });

  it("names each job of measure.yml in one gate, and only jobs that are there", () => {
    const jobs = [...(workflowText("measure.yml").split("\njobs:\n")[1] ?? "").matchAll(/^ {2}([\w-]+):$/gm)].map(([, id]) => id);
    const named = Object.values(RAISE_GATES).flatMap(({ jobs: files }) => files["measure.yml"] ?? []);
    expect([...named, "changes", "measure-ok"].sort()).toEqual(jobs.sort());
  });

  // A new version of the preset of the build settings starts no gate. This test fails when the preset changes the code,
  // and the new text of the file then starts the gates.
  it("has the options of the build that change the code, as tsc resolves them", () => {
    const bin = join(dirname(createRequire(import.meta.url).resolve("typescript/package.json")), "bin", "tsc");
    const shown = JSON.parse(execFileSync(process.execPath, [bin, "--showConfig", "-p", "tsconfig.json"], { cwd: PACKAGE, encoding: "utf8", maxBuffer: 2 ** 26 })) as { compilerOptions: Record<string, unknown> };
    // The options that esbuild and tsx read from a tsconfig.json (the documentation of esbuild, "TypeScript").
    const read = /^(?:allowJs|alwaysStrict|baseUrl|experimentalDecorators|emitDecoratorMetadata|importsNotUsedAsValues|jsx\w*|module|moduleResolution|paths|preserveValueImports|strict|target|useDefineForClassFields|verbatimModuleSyntax)$/;
    expect(Object.fromEntries(Object.entries(shown.compilerOptions).filter(([name]) => read.test(name)).sort())).toEqual(options);
  });
});

describe("the gates that a raise starts", () => {
  const measure = workflowText("measure.yml");
  const manifest = readFileSync(join(PACKAGE, "package.json"), "utf8");

  it("starts only the short gate for a new pin of a shared action", () => {
    expect(started(change({ [MEASURE]: swap(measure, /(setup-pnpm@)[0-9a-f]{40}/g, `$1${"0".repeat(40)}`) }, { [MEASURE]: measure }))).toEqual(["core"]);
    const bench = workflowText("bench.yml");
    const path = ".github/workflows/bench.yml";
    expect(started(change({ [path]: swap(bench, /(actions\/checkout@)[0-9a-f]{40}/g, `$1${"0".repeat(40)}`) }, { [path]: bench }))).toEqual([]);
    expect(started(change({ [path]: swap(bench, "runs-on: ubuntu-latest", "runs-on: ubuntu-22.04") }, { [path]: bench }))).toEqual(["speed"]);
  });

  // The gate "core" reads each new pin. An action that only another gate uses then has no read before the merge.
  // The tests of the template examine the three actions of the template that are not in the list.
  it("uses each action of the timed gates in the short gate", () => {
    const jobs = [["measure.yml", ["ladder", "ladder-verdict", "ladder-flip", "mode"]], ["bench.yml", []], ["ladder-plain.yml", []]] as const;
    const uses = (text: string): string[] => [...text.matchAll(/\buses: (\S+?)@/g)].map(([, name]) => name!).filter((name) => !/\/(?:changes|gate-summary|gate-record)$/.test(name));
    const short = uses(gateText(measure, ["measure"], true));
    expect(jobs.flatMap(([file, ids]) => uses(gateText(workflowText(file), ids, true))).filter((name) => !short.includes(name))).toEqual([]);
  });

  it("starts the gate of a changed job, each gate of the workflow for its settings, and none for a comment", () => {
    const older = (from: string | RegExp, to: string): string[] => started(change({ [MEASURE]: swap(measure, from, to) }, { [MEASURE]: measure }));
    expect(older('MODE_PARTS: "2"', 'MODE_PARTS: "3"')).toEqual(["mode"]);
    expect(older('COEVAL_MEASURE: "1"', 'COEVAL_MEASURE: "2"')).toEqual(["core"]);
    expect(older("    shell: bash", "    shell: sh")).toEqual(["ladder", "plain", "mode", "core"]);
    expect(older("jobs:\n", "jobs:\n  # An older comment.\n")).toEqual([]);
  });

  it("starts the gates with packages for a field of the manifest, and none for a version or a dependency", () => {
    const older = (fields: object): string[] => started(change({ [MANIFEST]: JSON.stringify({ ...(JSON.parse(manifest) as object), ...fields }) }));
    expect(older({ version: "0.0.1", devDependencies: {}, dependencies: {} })).toEqual([]);
    expect(older({ sideEffects: true })).toEqual(["speed", "ladder", "mode", "core"]);
  });

  /** A reader that takes a lock file as JSON: the packages of the kernel, and the version of each package in the closure. */
  const reader: LockReader = {
    parsePnpmLock: (text) => ({ importers: new Map([["packages/core", { path: "packages/core", packages: JSON.parse(text) as string[], links: [], fingerprint: "" }]]) }),
    closureChange: (before, after, roots) => {
      const of = (lock: Lock): string[] => roots.flatMap((root) => lock.importers.get(root)?.packages ?? []);
      return { settings: [], importers: [], packages: of(after).filter((key) => !of(before).includes(key)).map((purl) => ({ purl, kind: "added" })) };
    },
  };
  const lock = (before: readonly string[], after: readonly string[]): RaiseChange => change({ [LOCKFILE]: JSON.stringify(before) }, { [LOCKFILE]: JSON.stringify(after) });

  /** Each package of each gate, with one version, and a package that no gate loads. */
  const PACKAGES = [...new Set(Object.values(RAISE_GATES).flatMap(({ packages }) => packages)), "fast-check"].map((name) => `${name}@1.0.0`);
  const raised = (name: string): string[] => PACKAGES.map((key) => (key === `${name}@1.0.0` ? `${name}@1.0.1` : key));

  it("starts the gates that load a new version, and none for a package that no gate loads", () => {
    expect(started(lock(PACKAGES, raised("esbuild")), reader)).toEqual(["speed", "mode"]);
    expect(started(lock(PACKAGES, raised("vitest")), reader)).toEqual(["core"]);
    expect(started(lock(PACKAGES, raised("fast-check")), reader)).toEqual([]);
  });

  it("starts each gate with packages when no reader is there", () => {
    expect(started(lock(["fast-check@1.0.0"], ["fast-check@1.0.1"]))).toEqual(["speed", "ladder", "mode", "core"]);
  });

  it("starts each gate with packages when the reader fails, or when the lock file does not name a package of the gate", () => {
    const broken: LockReader = { ...reader, parsePnpmLock: () => { throw new Error("not a lock file"); } };
    const none = ["fast-check@1.0.0"];
    const all = ["speed", "ladder", "mode", "core"];
    expect(started(lock(PACKAGES, PACKAGES), reader)).toEqual([]);
    expect(started(lock(PACKAGES, PACKAGES), broken)).toEqual(all);
    expect(started(lock(PACKAGES, none), reader)).toEqual(all);
    // The keys of another form, for example a package URL, name no package of the gate
    expect(started(lock(PACKAGES.map((key) => `pkg:npm/${key}`), PACKAGES.map((key) => `pkg:npm/${key}`)), reader)).toEqual(all);
    expect(started(lock(PACKAGES, PACKAGES), {} as LockReader)).toEqual(all);
  });

  // The packages of a real key have the form of pnpm: the name, "@", the version and the peers in parentheses.
  it("finds each package of each gate in the importers of the real lock file", () => {
    const importers = readFileSync(join(PACKAGE, "..", "..", LOCKFILE), "utf8").split(/^importers:$/m).at(-1)!.split(/^packages:$/m)[0]!;
    const sections = importers.split(/^ {2}(?=\S)/m).filter((text) => /^(?:\.|packages\/core):\n/.test(text));
    const names = sections.flatMap((text) => [...text.matchAll(/^ {6}'?([^\s':]+)'?:$/gm)].map(([, name]) => name));
    expect(sections).toHaveLength(2);
    expect(Object.values(RAISE_GATES).flatMap(({ packages }) => packages).filter((name) => !names.includes(name))).toEqual([]);
  });

  it("starts no gate for another file", () => {
    expect(started(change({ "docs/ROADMAP.md": "", "packages/core/src/plan.ts": "" }))).toEqual([]);
  });

  it("reads the settings of a workflow and only the jobs of the gate", () => {
    const text = "on: push\njobs:\n  a:\n    x: 1\n  # a comment\n  b:\n    uses: actions/checkout@" + "a".repeat(40) + " # v1\n";
    expect(gateText(text, ["a"], false)).toBe("on: push\njobs:\n  a:\n    x: 1");
    expect(gateText(text, ["b"], false)).toBe("on: push\njobs:\n  b:\n    uses: actions/checkout");
    expect(gateText(text, [], true)).toContain("a".repeat(40));
  });
});

describe("the workflows read the script", () => {
  it.each([["measure.yml", ["mode", "ladder", "plain", "core"]], ["bench.yml", ["speed"]]])("%s starts a gate for its paths or for a raise", (file, gates) => {
    const text = workflowText(file);
    expect(text).toContain('run: node packages/core/bench/gate-raise.ts >> "$GITHUB_OUTPUT"');
    for (const gate of gates) expect(text).toMatch(new RegExp(`: \\$\\{\\{ steps\\.\\w+\\.outputs\\.match == 'true' \\|\\| steps\\.raise\\.outputs\\.${gate} == 'true' \\}\\}`));
  });
});

describe("a draft starts only the fast checks", () => {
  it.each([["ci.yml", "The fast checks of a draft", "CI OK"], ["lean.yml", "The model waits for ready", "Lean OK"], ["mutation.yml", "The mutation plan of a draft", "Mutation OK"]])("%s gives a draft another name of its check", (file, draft, ready) => {
    const text = workflowText(file);
    expect(text).toContain("  pull_request:\n    types: [opened, synchronize, reopened, ready_for_review]\n");
    expect(text).toContain(`    name: \${{ github.event.pull_request.draft && '${draft}' || '${ready}' }}\n`);
    expect(text).not.toContain(`    name: ${ready}\n`);
  });

  it("lets only a draft skip the site check", () => {
    const text = workflowText("ci.yml");
    expect(text).toContain("  site:\n    if: ${{ !github.event.pull_request.draft }}\n");
    expect(text).toContain("    needs: [ci, site]\n");
    expect(text).toContain("          allow-skip: ${{ github.event.pull_request.draft && 'site' || '' }}\n");
  });

  it("starts each step of the Lean job only when the model changed", () => {
    const steps = (workflowText("lean.yml").split("\n    steps:\n")[1] ?? "").split(/^ {6}- /m).slice(1);
    const [, ...others] = steps;
    expect(steps[0]).toMatch(/^id: changes\n/);
    expect(others.length).toBeGreaterThan(5);
    expect(others.filter((step) => !step.includes("        if: steps.changes.outputs.match == 'true'\n"))).toEqual([]);
  });
});
