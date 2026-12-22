import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { docEquals, formulaMachine, generate, Held, isClosure, isEnvelope, type Json, makeContext, prepare, typePath, typesOf } from "./index.ts";
import { DEFAULT_RUN, scaled, seedAt } from "./corpus.test-support.ts";

/** The path of the executable of the model. Only the workflow `lean.yml` sets it. Without it, the comparison shows as skipped. */
const MODEL = process.env["COEVAL_LEAN_MODEL"];
const COUNT = scaled(2000);

const NAMES: Record<string, Json> = { a: 1, b: [1, 2], c: { d: true } };
const CLOSURE = Symbol.for("coeval.closure");
/** The results that a run reaches: the value, and each code of an error. */
const REACHED = ["#CALC!", "#DEPTH!", "#KIND?", "#N/A", "#NAME?", "#REF!", "#STEP?", "#VALUE!", "value"];
const name = (...path: readonly Json[]): Json => ({ type: "ref", value: ["names", ...path] });
const self: Json = { type: "fn", value: { params: ["f"], body: { type: "call", value: { fn: name("f"), args: [name("f")] } } } };
/** The documents of the rules that the generator seldom reaches. Each run has them. */
const FIXED: readonly Json[] = [
  { type: "call", value: { fn: self, args: [self] } },
  name("b", -1),
  { type: "let", value: { bind: { x: name("none") }, body: name() } },
  { type: "let", value: { bind: { x: name("none") }, body: name("x") } },
  { type: "let", value: { bind: { x: name("none") }, body: { type: "let", value: { bind: { y: name() }, body: name("y", "x") } } } },
  { type: "let", value: { bind: { a: 2 }, body: name("a") } },
  { type: "call", value: { fn: { type: "fn", value: { params: ["p"], body: name("p") } } } },
  { type: "call", value: { fn: { type: "fn", value: { params: [], body: 1 } }, args: [2] } },
  { type: "record", value: { z: { type: "ref", value: ["nowhere"] }, a: { type: "nothing", value: 1 } } },
];

/** The one operation of the profile. The model has the same rule in `addAll`. */
function add(...values: readonly unknown[]): number {
  let sum = 0;
  for (const value of values) {
    if (typeof value !== "number") throw new Error("The operation add takes numbers.");
    sum += value;
  }
  return sum;
}

const machine = formulaMachine({ ops: { add } }, { plain: true, roots: ["names"] });
/** A machine with a wrong operation. The comparison finds it, thus a pass of the comparison means something. */
const mutant = formulaMachine({ ops: { add: (...values: readonly unknown[]) => add(...values) + 1 } }, { plain: true, roots: ["names"] });
const types = [...typesOf(machine.world).filter((type) => type[0] !== "ext"), ["ops", "add"], ["ops", "gone"]];

/** This function replaces each number that the model does not hold. A generated document has few of them. */
function wholeNumbers(value: Json): Json {
  if (typeof value === "number") return Number.isSafeInteger(value) && !Object.is(value, -0) ? value : 7;
  if (Array.isArray(value)) return value.map(wholeNumbers);
  if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, wholeNumbers(item as Json)]));
  return value;
}

/** This function tells if the model covers a document. The model has no `ext` and no field `own`. */
function covered(value: Json): boolean {
  if (Array.isArray(value)) return value.every(covered);
  if (typeof value !== "object" || value === null) return true;
  if (isEnvelope(value) && (value.own !== undefined || typePath(value.type)?.[0] === "ext")) return false;
  return Object.values(value).every((item) => covered(item as Json));
}

/** This function writes a value for the model. The form keeps the order of the keys of each record. */
function encode(value: Json): unknown {
  if (Array.isArray(value)) return { a: value.map(encode) };
  if (typeof value !== "object" || value === null) return value;
  return { o: Object.entries(value).map(([key, item]) => [key, encode(item as Json)]) };
}

/** This function gives the form of a value that the model prints. */
function normal(value: unknown): Json {
  if (value === undefined) return { undefined: true };
  if (isClosure(value)) return { closure: [...(value as unknown as Record<symbol, { readonly params: readonly string[] }>)[CLOSURE]!.params] };
  if (value instanceof Held) return { held: value.error.code };
  if (Array.isArray(value)) return value.map(normal);
  if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normal(item)]));
  return value as Json;
}

/** This function gives the result of the plan, in the form that the model prints. */
function planned(doc: Json, on = machine): Json {
  const result = prepare(on, doc, { declaredType: "lit" }).evaluate(makeContext(NAMES));
  return result.ok ? { value: normal(result.value) } : { error: result.error.code };
}

/** This function makes the documents of a run. */
function documents(count: number, seed: number): Json[] {
  const out: Json[] = [];
  for (let index = 0; index < count; index += 1) {
    const doc = wholeNumbers(
      generate(machine.world, {
        seed: seed * 1000003 + index,
        declaredType: "lit",
        names: Object.keys(NAMES),
        types,
        hints: (type, path) => (type[0] === "call" && path[0] === "fn" ? [["fn"], ["ref"]] : undefined),
        data: (type, rng) => (type[0] === "lit" && rng.chance(0.1) ? { type: "ref", value: ["names", "a"] } : undefined),
      }) as Json,
    );
    if (covered(doc)) out.push(doc);
  }
  return out;
}

describe("the Lean model", () => {
  let built: { readonly generated: readonly Json[]; readonly docs: readonly Json[]; readonly expected: readonly Json[] } | undefined;
  /** This function gives the documents of the run and the results of the plan. The two tests use one corpus. */
  const run = (): NonNullable<typeof built> => {
    if (built !== undefined) return built;
    const generated = documents(COUNT, seedAt(1));
    const docs = [...FIXED, ...generated];
    return (built = { generated, docs, expected: docs.map((doc) => planned(doc)) });
  };

  it("[GEN.REACH] the documents for the model reach each result that the model covers", () => {
    const { generated, expected } = run();
    expect(generated.length).toBeGreaterThan(COUNT * 0.9);
    const reached = new Set(expected.map((result) => (result as { readonly error?: string }).error ?? "value"));
    // A few codes are rare, thus 2000 documents of other seeds can miss one.
    const many = DEFAULT_RUN || COUNT >= 20_000;
    if (many) expect(REACHED.filter((result) => !reached.has(result))).toEqual([]);
    const kept = expected.flatMap((result) => JSON.stringify(result).match(/"(closure|held|undefined)":/g) ?? []);
    if (many) expect([...new Set(kept)].sort()).toEqual(['"closure":', '"held":', '"undefined":']);
  });

  it.skipIf(MODEL === undefined)("[AGREE.LEAN] the model gives the result of the plan for each generated document", () => {
    const { docs, expected } = run();
    const input = docs.map((doc) => JSON.stringify([encode(NAMES), encode(doc)])).join("\n");
    const model = spawnSync(MODEL as string, [], { input: `${input}\n`, encoding: "utf8", maxBuffer: 2 ** 30 });
    expect(model.status).toBe(0);
    const lines = model.stdout.trimEnd().split("\n");
    expect(lines.length).toBe(docs.length);

    const differences = docs.flatMap((doc, index) => {
      const given = JSON.parse(lines[index] as string) as Json;
      return docEquals(given, expected[index]) ? [] : [{ doc, model: given, plan: expected[index] }];
    });
    expect(differences.slice(0, 5)).toEqual([]);
    expect(docs.filter((doc, index) => !docEquals(JSON.parse(lines[index] as string) as Json, planned(doc, mutant))).length).toBeGreaterThan(0);
  });
});
