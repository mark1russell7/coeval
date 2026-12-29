import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateExpression } from "@mark1russell7/conventions";
import { seedsFrom } from "@mark1russell7/rigor-generators";
import { build } from "esbuild";
import * as fc from "fast-check";
import { beforeAll, describe, expect, it } from "vitest";
import * as github from "./github.ts";
import * as kit from "./index.ts";

// The gates of D321. The package has no dependencies, thus each entry must hold all its code. These tests bundle each entry
// from the source, as the build does, and they read with the bundle, not with the source.
const folder = fileURLToPath(new URL("..", import.meta.url));

interface Bundle {
  readonly text: string;
  readonly bytes: number;
  readonly imports: readonly string[];
  readonly inputs: readonly string[];
}

async function bundle(entry: string): Promise<Bundle> {
  const result = await build({ entryPoints: [join(folder, "src", entry)], bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], write: false, metafile: true, logLevel: "silent" });
  const [output] = Object.values(result.metafile.outputs);
  return {
    text: result.outputFiles[0]?.text ?? "",
    bytes: output?.bytes ?? 0,
    imports: output?.imports.map((one) => one.path) ?? [],
    inputs: Object.entries(output?.inputs ?? {}).flatMap(([path, input]) => (input.bytesInOutput > 0 ? [path] : [])),
  };
}

const load = async <M>(text: string): Promise<M> => (await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(text).toString("base64")}`)) as M;

const bundles: Record<string, Bundle> = {};
let light: typeof github;

beforeAll(async () => {
  bundles["index.ts"] = await bundle("index.ts");
  bundles["github.ts"] = await bundle("github.ts");
  light = await load<typeof github>(bundles["github.ts"].text);
});

describe("the package has no dependencies (D321)", () => {
  it("names no dependency of an install", () => {
    const manifest = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as Record<string, unknown>;
    expect([manifest["dependencies"], manifest["peerDependencies"], manifest["optionalDependencies"]]).toEqual([undefined, undefined, undefined]);
  });

  it.each(["index.ts", "github.ts"])("imports nothing and holds no code of node_modules in the entry %s", (entry) => {
    expect(bundles[entry]?.imports).toEqual([]);
    expect(bundles[entry]?.inputs.filter((path) => path.includes("node_modules"))).toEqual([]);
  });

  // The limit is approximately 1.3 times the size of 2026-12-22. A larger entry has code of the kernel that the kit does not use.
  it.each(["index.ts", "github.ts"])("keeps the entry %s under 130 kB before a minifier", (entry) => {
    expect(bundles[entry]?.bytes).toBeGreaterThan(10_000);
    expect(bundles[entry]?.bytes).toBeLessThan(130_000);
  });
});

const workflows = join(folder, "..", "..", ".github", "workflows");
const corpus = join(folder, "..", "workflow-github", "corpus", "template");
const texts = [workflows, corpus].flatMap((path) => readdirSync(path).filter((name) => /\.ya?ml$/.test(name)).map((name) => readFileSync(join(path, name), "utf8")));
const sources = [...new Set(texts.flatMap((text) => (github.splitText(text) ?? []).flatMap((part) => ("source" in part ? [part.source.trim()] : []))))];

describe("the entry ./github", () => {
  it("reads each expression of the corpus as the add-on and as the linter do", () => {
    expect(sources.length).toBeGreaterThan(100);
    for (const text of sources) {
      expect(light.parseExpression(text), text).toEqual(github.parseExpression(text));
      expect(light.parseExpression(text).ok, text).toBe(evaluateExpression(text, "push") !== undefined);
    }
  });

  it("gives the place of the first problem of a bad text", () => {
    expect(light.parseExpression("a ==")).toMatchObject({ ok: false, issue: { offset: 4 } });
  });

  it("prints a document that it reads back", async () => {
    const name = fc.constantFrom("github.ref", "inputs.version", "secrets.TOKEN", "'a''b'", "0xff", "null", "success()");
    const text = fc.letrec<{ term: string }>((tie) => ({
      term: fc.oneof({ maxDepth: 4 }, name, fc.tuple(tie("term"), fc.constantFrom("&&", "||", "==", "<"), tie("term")).map(([a, op, b]) => `(${a} ${op} ${b})`), tie("term").map((a) => `!(${a})`)),
    })).term;
    await fc.assert(fc.property(text, (source) => {
      const read = light.parseExpression(source);
      if (!read.ok) throw new Error(`${source}: ${read.issue.message}`);
      expect(light.parseExpression(light.printExpression(read.doc))).toEqual(read);
    }), { seed: seedsFrom(process.env["COEVAL_SEED"], [321])[0] as number, numRuns: 200 });
  });
});

describe("the entry of the kit", () => {
  it("parses, prints and checks with a profile, from the bundle", async () => {
    const own = await load<typeof kit>(bundles["index.ts"]?.text ?? "");
    const read = own.parse(own.STD_SYNTAX, "1 + 2 * 3");
    expect(read).toEqual(kit.parse(kit.STD_SYNTAX, "1 + 2 * 3"));
    expect(read.ok && own.print(own.STD_SYNTAX, read.doc)).toEqual({ ok: true, value: "1 + 2 * 3" });
    expect(own.checkSyntax(own.STD_SYNTAX)).toEqual(kit.checkSyntax(kit.STD_SYNTAX));
  });
});
